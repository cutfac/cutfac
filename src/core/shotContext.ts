import { Effect, Option, Schema } from "effect";

import { clipSpan } from "./clipSlice.ts";
import { secondsAt, timeline, type Composition } from "./composition.ts";
import { loadFilm } from "./compositionStore.ts";
import { formatTimecode } from "./editTarget.ts";
import { InvalidRequest } from "./errors.ts";
import type { Item } from "./items.ts";
import type { Feedback } from "./schema.ts";
import { shotsOf, type ShotRef } from "./shotRef.ts";
import type { Shot as PlanShot } from "./storyboard.ts";
import {
  STYLE_CHECK_FILE,
  StyleCheckDoc,
  styleCheckFolder,
  type LayerCheck,
  type ShotCheck,
} from "./styleCheckSchema.ts";
import { Workspace } from "./workspace.ts";

const checkFile = Schema.fromJsonString(StyleCheckDoc);

const decodeCheck = Schema.decodeEffect(checkFile);

const SOURCE_EPSILON = 1e-6;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const productionCreative = (item: Item, production: string) => {
  const entry = item.doc.feedback.find((feedback) => feedback.id === production);
  const creative = entry?.creative;

  return creative?.kind === "produce" ? creative : undefined;
};

export const storedShot = Effect.fn("shot.storedShot")(function* (item: Item, shot: ShotRef) {
  const plan = productionCreative(item, shot.production)?.plan;
  const numbers: number[] = [];

  for (const entry of shotsOf(shot)) {
    const position = plan?.shots.findIndex((candidate) => candidate.id === entry.shot) ?? -1;

    if (position < 0)
      return yield* new InvalidRequest({
        message: "That storyboard cut is no longer in the production plan. Pick it again.",
      });

    numbers.push(position + 1);
  }

  const stored: Mutable<ShotRef> = {
    production: shot.production,
    shot: shot.shot,
    number: numbers[0] ?? shot.number,
  };

  if (shot.rest !== undefined)
    stored.rest = shot.rest.map((entry, index) => ({
      shot: entry.shot,
      number: numbers[index + 1] ?? entry.number,
    }));

  if (shot.piece !== undefined) stored.piece = shot.piece;

  return stored satisfies ShotRef;
});

export interface ShotPiece {
  readonly from: number;
  readonly until: number;
  readonly scenes: readonly string[];
}

export function shotPieces(film: Composition, shotId: string): ShotPiece[] {
  const pieces: { from: number; until: number; scenes: string[] }[] = [];
  let previous: { readonly until: number; readonly sourceUntil: number } | undefined;

  for (const entry of timeline(film)) {
    const clip = clipSpan(entry.scene);

    if (clip.id !== shotId) continue;

    const last = pieces[pieces.length - 1];

    if (
      last !== undefined &&
      previous !== undefined &&
      previous.until === entry.from &&
      Math.abs(previous.sourceUntil - clip.from) <= SOURCE_EPSILON
    ) {
      last.until = entry.until;
      last.scenes.push(entry.scene.id);
    } else {
      pieces.push({ from: entry.from, until: entry.until, scenes: [entry.scene.id] });
    }

    previous = { until: entry.until, sourceUntil: clip.until };
  }

  return pieces;
}

const issueText = (layer: LayerCheck) =>
  layer.issues.length === 0
    ? undefined
    : `${layer.layer} ${layer.issues
        .map((issue) =>
          issue === "apart"
            ? layer.apartFrom !== undefined && layer.apartFrom.length > 0
              ? `apart from ${layer.apartFrom.join(", ")}`
              : "apart"
            : issue,
        )
        .join(", ")}`;

const cutDetailLines = Effect.fnUntraced(function* (
  item: Item,
  plan: readonly PlanShot[] | undefined,
  shotId: string,
  checkDoc: StyleCheckDoc | undefined,
) {
  const ws = yield* Workspace;
  const shot = plan?.find((entry) => entry.id === shotId);
  const lines: string[] = [];

  if (shot !== undefined) {
    lines.push(`- Intent: ${shot.purpose}`);
    lines.push(`- Line: ${shot.line.trim() === "" ? "(silent)" : shot.line}`);
    lines.push(`- Visual: ${shot.visual}`);

    if (shot.frame !== undefined) {
      const layers = yield* Effect.forEach(shot.frame.layers, (layer) =>
        Effect.map(
          ws.abs(`${item.dir}/${layer.src}`),
          (path) =>
            `${layer.id} (${path}) center ${layer.x},${layer.y} size ${layer.width}×${layer.height}`,
        ),
      );

      lines.push(
        `- Style frame ${shot.frame.width}×${shot.frame.height} on ${shot.frame.background}: ${layers.join("; ")}`,
      );
    }
  }

  const check: ShotCheck | undefined = checkDoc?.shots.find((entry) => entry.shot === shotId);

  if (check !== undefined) {
    const parts = [
      `${check.state} at frame ${check.frame}${check.time === undefined ? "" : ` (${check.time}s)`}, chosen by ${check.by}`,
    ];

    if (check.note !== undefined && check.note !== "") parts.push(`note: ${check.note}`);

    if (check.pair !== undefined) {
      const pairPath = `${item.dir}/${check.pair}`;

      const pair = yield* Effect.option(
        Effect.flatMap(ws.abs(pairPath), (path) =>
          Effect.map(ws.exists(pairPath), (exists) => (exists ? path : undefined)),
        ),
      );

      if (Option.isSome(pair) && pair.value !== undefined) parts.push(`pair image ${pair.value}`);
    }

    const issues = check.layers.map(issueText).filter((issue) => issue !== undefined);

    if (issues.length > 0) parts.push(`issues: ${issues.join("; ")}`);
    lines.push(`- Last style check: ${parts.join("; ")}`);
  }

  return lines;
});

export const shotLines = Effect.fn("shot.lines")(function* (item: Item, feedback: Feedback) {
  const ref = feedback.shot;

  if (ref === undefined) return [];

  const ws = yield* Workspace;
  const creative = productionCreative(item, ref.production);
  const plan = creative?.plan;

  const notes = [
    creative?.base === undefined ? undefined : `plan version ${creative.base}`,
    creative?.row === undefined ? undefined : `row ${creative.row}`,
  ].filter((note) => note !== undefined);

  const suffix = notes.length === 0 ? "" : ` (${notes.join(", ")})`;
  const cuts = shotsOf(ref);
  const multi = ref.rest !== undefined;

  const lines = [
    multi
      ? `Storyboard cuts: this request covers cuts ${cuts.map((cut) => cut.number).join(", ")} of the storyboard behind production request ${ref.production}${suffix}`
      : `Storyboard cut: this request is about cut ${ref.number} of the storyboard behind production request ${ref.production}${suffix}`,
  ];

  const saved = yield* Effect.option(
    Effect.flatMap(
      ws.readText(`${item.dir}/${styleCheckFolder(ref.production)}/${STYLE_CHECK_FILE}`),
      (text) => decodeCheck(text),
    ),
  );

  const checkDoc = Option.getOrUndefined(saved);

  for (const cut of cuts) {
    if (multi) lines.push(`Cut ${cut.number}:`);

    lines.push(...(yield* cutDetailLines(item, plan?.shots, cut.shot, checkDoc)));
  }

  const film = Option.getOrUndefined(yield* Effect.option(loadFilm(item)));

  if (film !== undefined) {
    for (const cut of cuts) {
      const pieces = shotPieces(film, cut.shot);

      if (pieces.length > 1) {
        const spans = pieces.map(
          (piece) =>
            `${formatTimecode(secondsAt(film.fps, piece.from))}–${formatTimecode(secondsAt(film.fps, piece.until))} (scenes ${piece.scenes.join(", ")})`,
        );

        lines.push(`- Cut ${cut.number} now plays in ${pieces.length} pieces: ${spans.join(", ")}`);
      }
    }
  }

  if (multi) {
    lines.push(
      "Keep these cuts' approved composition, color and texture unless the request asks to change them. The marked range spans these cuts in the film.",
    );
  } else if (ref.piece !== undefined) {
    lines.push(
      `Keep this cut's approved composition, color and texture unless the request asks to change them. The marked range is piece ${ref.piece.index} of ${ref.piece.count}. If the change is about the whole cut, keep the other pieces consistent or ask the user.`,
    );
  } else {
    lines.push(
      "Keep this cut's approved composition, color and texture unless the request asks to change them. The marked range is the cut's current span in the film.",
    );
  }

  return lines;
});
