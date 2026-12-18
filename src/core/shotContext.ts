import { Effect, Option, Schema } from "effect";

import { InvalidRequest } from "./errors.ts";
import type { Item } from "./items.ts";
import type { Feedback } from "./schema.ts";
import type { ShotRef } from "./shotRef.ts";
import {
  STYLE_CHECK_FILE,
  StyleCheckDoc,
  styleCheckFolder,
  type LayerCheck,
} from "./styleCheckSchema.ts";
import { Workspace } from "./workspace.ts";

const checkFile = Schema.fromJsonString(StyleCheckDoc);

const decodeCheck = Schema.decodeEffect(checkFile);

export const storedShot = Effect.fn("shot.storedShot")(function* (item: Item, shot: ShotRef) {
  const production = item.doc.feedback.find((entry) => entry.id === shot.production);
  const creative = production?.creative;
  const plan = creative?.kind === "produce" ? creative.plan : undefined;
  const position = plan?.shots.findIndex((entry) => entry.id === shot.shot) ?? -1;

  if (position < 0)
    return yield* new InvalidRequest({
      message: "That storyboard cut is no longer in the production plan. Pick it again.",
    });

  return { ...shot, number: position + 1 } satisfies ShotRef;
});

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

export const shotLines = Effect.fn("shot.lines")(function* (item: Item, feedback: Feedback) {
  const ref = feedback.shot;

  if (ref === undefined) return [];

  const ws = yield* Workspace;
  const production = item.doc.feedback.find((entry) => entry.id === ref.production);
  const creative = production?.creative;
  const plan = creative?.kind === "produce" ? creative.plan : undefined;
  const shot = plan?.shots.find((entry) => entry.id === ref.shot);

  const notes = [
    creative?.base === undefined ? undefined : `plan version ${creative.base}`,
    creative?.row === undefined ? undefined : `row ${creative.row}`,
  ].filter((note) => note !== undefined);

  const lines = [
    `Storyboard cut: this request is about cut ${ref.number} of the storyboard behind production request ${ref.production}${notes.length === 0 ? "" : ` (${notes.join(", ")})`}`,
  ];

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

  const saved = yield* Effect.option(
    Effect.flatMap(
      ws.readText(`${item.dir}/${styleCheckFolder(ref.production)}/${STYLE_CHECK_FILE}`),
      (text) => decodeCheck(text),
    ),
  );

  if (Option.isSome(saved)) {
    const check = saved.value.shots.find((entry) => entry.shot === ref.shot);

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
  }

  lines.push(
    "Keep this cut's approved composition, color and texture unless the request asks to change them. The marked range is the cut's current span in the film.",
  );

  return lines;
});
