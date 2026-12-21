import { Effect, Option, Schema } from "effect";

import { adoptedPlan } from "./adoption.ts";
import type { Composition, LiveComposition } from "./composition.ts";
import { filmToken } from "./compositionEdits.ts";
import { liveComposition } from "./compositionStore.ts";
import { type CutfacError, InvalidRequest } from "./errors.ts";
import { withItemLock } from "./itemLock.ts";
import { type IfMatch, NO_REVISION, checkMatch, ownerOf, textRevision } from "./itemRevision.ts";
import { getItem, type Item } from "./items.ts";
import type { Concept } from "./storyboard.ts";
import { prunePairs, removePair, renderPair } from "./styleCheckPairs.ts";
import {
  STYLE_CHECK_FILE,
  styleCheckFolder,
  type ShotCheck,
  StyleCheckDoc,
  type StyleCheckView,
  type StyleFrameChoice,
} from "./styleCheckSchema.ts";
import type { StyleFrame } from "./styleFrame.ts";
import { bestFrame, checkShot, shotFrameRanges, type FramedShot } from "./styleFrameCheck.ts";
import { nowIso } from "./time.ts";
import { Workspace } from "./workspace.ts";

const StyleCheckJson = Schema.fromJsonString(StyleCheckDoc, { space: 2 });

const encodeDoc = Schema.encodeEffect(StyleCheckJson);

const decodeDoc = Schema.decodeEffect(StyleCheckJson);

const RENDER_NOTE = "Render the film to compare frames visually.";

const invalid = (message: string) => new InvalidRequest({ message });

const fileOf = (item: Pick<Item, "dir">, production: string) =>
  `${item.dir}/${styleCheckFolder(production)}/${STYLE_CHECK_FILE}`;

const folderOf = (item: Pick<Item, "dir">, production: string) =>
  `${item.dir}/${styleCheckFolder(production)}`;

const stampOf = (doc: Pick<StyleCheckDoc, "revision" | "media">) => ({
  ...(doc.revision !== undefined && { revision: doc.revision }),
  ...(doc.media !== undefined && { media: doc.media }),
});

const describesLive = (doc: StyleCheckDoc, live: LiveComposition | undefined) =>
  live === undefined
    ? doc.revision === undefined && doc.media === undefined
    : doc.revision === live.revision && doc.media === live.film.output;

interface PlanFramedShot {
  readonly id: string;
  readonly number: number;
  readonly seconds: number;
  readonly styleFrame: StyleFrame;
  readonly framed: FramedShot;
}

const framedShots = (plan: Concept): PlanFramedShot[] =>
  plan.shots.flatMap((shot, index): PlanFramedShot[] => {
    if (shot.id === undefined || shot.frame === undefined) return [];

    const id = shot.id;
    const styleFrame = shot.frame;

    return [
      {
        id,
        number: index + 1,
        seconds: shot.seconds,
        styleFrame,
        framed: { ...shot, id, frame: styleFrame },
      },
    ];
  });

const productionOf = Effect.fnUntraced(function* (item: Item, production: string) {
  const entry = item.doc.feedback.find((feedback) => feedback.id === production);

  if (entry === undefined) return yield* invalid(`Unknown production request: ${production}.`);

  const creative = entry.creative;

  if (creative === undefined || creative.kind !== "produce")
    return yield* invalid(`Feedback ${production} is not a production request with a plan.`);

  const plan = adoptedPlan(creative);

  if (Option.isNone(plan))
    return yield* invalid(`Feedback ${production} is not a production request with a plan.`);

  return { plan: plan.value, adopted: creative.adopt !== undefined };
});

const bySceneFilm = (film: Composition, adopted: boolean): Composition =>
  adopted ? { ...film, scenes: film.scenes.map(({ clip: _clip, ...scene }) => scene) } : film;

const blankFilm = (frame: StyleFrame): Composition => ({
  version: 1,
  output: "none.mp4",
  width: frame.width,
  height: frame.height,
  fps: { num: 30, den: 1 },
  scenes: [],
});

const formatRanges = (ranges: ReadonlyArray<{ readonly from: number; readonly until: number }>) =>
  ranges.length === 0
    ? "none"
    : ranges
        .map((range) =>
          range.from === range.until - 1 ? `${range.from}` : `${range.from}–${range.until - 1}`,
        )
        .join(", ");

const checkFrame = (shot: PlanFramedShot, frame: number, film: Composition | undefined) => {
  if (!Number.isInteger(frame) || frame < 0)
    return Effect.fail(invalid(`Frame ${frame} is outside shot ${shot.id}'s frames.`));

  if (film !== undefined) {
    const ranges = shotFrameRanges(film, shot.id);
    const present = ranges.some((range) => frame >= range.from && frame < range.until);

    if (!present)
      return Effect.fail(
        invalid(
          `Frame ${frame} is outside shot ${shot.id}'s frames in the film (${formatRanges(ranges)}).`,
        ),
      );

    return Effect.void;
  }

  const total = shot.seconds * 30;

  if (frame >= total) {
    const last = Math.max(0, Math.ceil(total) - 1);

    return Effect.fail(
      invalid(`Frame ${frame} is outside shot ${shot.id}'s planned frames (0–${last}).`),
    );
  }

  return Effect.void;
};

/** The saved check, if it reads, and the token of its bytes: "none" without the file. */
export const loadStyleCheck = Effect.fn("styleCheck.load")(function* (
  item: Pick<Item, "dir">,
  production: string,
) {
  const ws = yield* Workspace;
  const file = fileOf(item, production);
  const found = yield* ws.exists(file).pipe(Effect.option);
  const absent = { doc: Option.none<StyleCheckDoc>(), revision: NO_REVISION };

  if (!Option.contains(found, true)) return absent;
  const text = yield* ws.readText(file).pipe(Effect.option);

  if (Option.isNone(text)) return absent;

  return {
    doc: yield* decodeDoc(text.value).pipe(Effect.option),
    revision: yield* textRevision(text.value),
  };
});

export const readStyleCheck = Effect.fn("styleCheck.read")(function* (
  item: Pick<Item, "dir">,
  production: string,
) {
  return (yield* loadStyleCheck(item, production)).doc;
});

const writeStyleCheck = Effect.fnUntraced(function* (
  item: Pick<Item, "dir">,
  production: string,
  doc: StyleCheckDoc,
) {
  const ws = yield* Workspace;

  const text = yield* encodeDoc(doc).pipe(
    Effect.mapError((error) =>
      invalid("The style frame check could not be saved. " + error.message),
    ),
  );

  yield* ws.safeDirectory(folderOf(item, production));
  yield* ws.writeText(fileOf(item, production), text);
});

export const styleCheckView = Effect.fn("styleCheck.view")(function* (
  id: string,
  production: string,
) {
  const item = yield* getItem(id);
  const { plan, adopted } = yield* productionOf(item, production);
  const framed = framedShots(plan);
  const loaded = yield* loadStyleCheck(item, production);
  const saved = Option.getOrNull(loaded.doc);
  const { revision } = loaded;
  const live = yield* liveComposition(item);

  if (Option.isNone(live)) return { saved, current: [], revision } satisfies StyleCheckView;

  const film = bySceneFilm(live.value.film, adopted);

  const current = framed.map((target) => {
    const previous = saved?.shots.find((entry) => entry.shot === target.id);

    if (previous !== undefined && previous.by !== "auto")
      return checkShot(film, target.framed, target.number, previous.frame, previous.by);

    const frame = Option.getOrElse(bestFrame(film, target.id, target.styleFrame), () => 0);

    return checkShot(film, target.framed, target.number, frame, "auto");
  });

  return { saved, current, revision } satisfies StyleCheckView;
});

/**
 * The user picks the frame that represents a shot. With `ifMatch`, the item's incarnation, the
 * saved check and the film must still be the ones it names, so a late choice never overwrites a
 * newer one.
 */
export const chooseStyleFrame = Effect.fn("styleCheck.chooseFrame")(
  function* (id: string, choice: StyleFrameChoice, ifMatch?: IfMatch) {
    const item = yield* getItem(id);
    const owner = ownerOf(item);
    yield* checkMatch(ifMatch, "film", owner, yield* filmToken(item));
    const existing = yield* loadStyleCheck(item, choice.production);
    yield* checkMatch(ifMatch, "style", owner, existing.revision);
    const { plan, adopted } = yield* productionOf(item, choice.production);
    const target = framedShots(plan).find((shot) => shot.id === choice.shot);

    if (target === undefined)
      return yield* invalid(`Shot ${choice.shot} has no style frame in this production.`);

    const live = yield* liveComposition(item);
    const film = Option.getOrUndefined(Option.map(live, (doc) => bySceneFilm(doc.film, adopted)));

    yield* checkFrame(target, choice.frame, film);
    const previous = Option.getOrNull(existing.doc);

    const check =
      film === undefined
        ? checkShot(
            blankFilm(target.styleFrame),
            target.framed,
            target.number,
            choice.frame,
            "user",
          )
        : checkShot(film, target.framed, target.number, choice.frame, "user");

    const previousCheck = previous?.shots.find((entry) => entry.shot === target.id);

    const chosen: ShotCheck =
      previousCheck?.note !== undefined ? { ...check, note: previousCheck.note } : check;

    const shots =
      previous === null
        ? [chosen]
        : previous.shots.some((entry) => entry.shot === target.id)
          ? previous.shots.map((entry) => (entry.shot === target.id ? chosen : entry))
          : [...previous.shots, chosen];

    const base: StyleCheckDoc = {
      version: 1,
      production: choice.production,
      at: yield* nowIso,
      shots,
      notes: previous?.notes ?? [],
    };

    const stamped: StyleCheckDoc = previous === null ? base : { ...base, ...stampOf(previous) };

    const doc: StyleCheckDoc = previous?.checked === true ? { ...stamped, checked: true } : stamped;

    yield* writeStyleCheck(item, choice.production, doc);
    yield* removePair(item, styleCheckFolder(choice.production), target.number);

    return yield* styleCheckView(id, choice.production);
  },
  (effect, id) => withItemLock("composition", { id }, effect),
);

export interface StyleCheckFramesInput {
  readonly frames?: ReadonlyArray<{ readonly shot: string; readonly frame: number }> | undefined;
  readonly notes?: ReadonlyArray<{ readonly shot: string; readonly note: string }> | undefined;
}

export const checkStyleFrames = Effect.fn("styleCheck.check")(
  function* (
    id: string,
    production: string,
    input: StyleCheckFramesInput = {},
    before?: Effect.Effect<void, CutfacError, Workspace>,
  ) {
    if (before !== undefined) yield* before;
    const ws = yield* Workspace;
    const item = yield* getItem(id);
    const { plan, adopted } = yield* productionOf(item, production);
    const framed = framedShots(plan);
    const live = yield* liveComposition(item);
    const liveFilm = Option.getOrUndefined(Option.map(live, (doc) => doc.film));
    const film = liveFilm === undefined ? undefined : bySceneFilm(liveFilm, adopted);
    const requested = new Map<string, number>();

    for (const entry of input.frames ?? []) {
      const target = framed.find((shot) => shot.id === entry.shot);

      if (target === undefined)
        return yield* invalid(`Shot ${entry.shot} has no style frame in this production.`);

      yield* checkFrame(target, entry.frame, film);
      requested.set(entry.shot, entry.frame);
    }

    const requestedNotes = new Map<string, string>();

    for (const entry of input.notes ?? []) {
      const target = framed.find((shot) => shot.id === entry.shot);

      if (target === undefined)
        return yield* invalid(`Shot ${entry.shot} has no style frame in this production.`);

      if (entry.note.length > 500)
        return yield* invalid(`Keep the note for shot ${entry.shot} under 500 characters.`);

      requestedNotes.set(entry.shot, entry.note);
    }

    const existing = yield* readStyleCheck(item, production);
    const previous = Option.getOrNull(existing);

    const checks = framed.map((target) => {
      const previousCheck = previous?.shots.find((entry) => entry.shot === target.id);
      const callFrame = requested.get(target.id);
      let frame: number;
      let by: "agent" | "user" | "auto";

      if (previousCheck !== undefined && previousCheck.by === "user") {
        frame = previousCheck.frame;
        by = "user";
      } else if (callFrame !== undefined) {
        frame = callFrame;
        by = "agent";
      } else if (previousCheck !== undefined && previousCheck.by === "agent") {
        frame = previousCheck.frame;
        by = "agent";
      } else {
        frame =
          film === undefined
            ? 0
            : Option.getOrElse(bestFrame(film, target.id, target.styleFrame), () => 0);
        by = "auto";
      }

      const check =
        film === undefined
          ? checkShot(blankFilm(target.styleFrame), target.framed, target.number, frame, by)
          : checkShot(film, target.framed, target.number, frame, by);

      const replacement = requestedNotes.get(target.id);
      const note = replacement !== undefined ? replacement : previousCheck?.note;

      return note !== undefined ? { ...check, note } : check;
    });

    const folder = styleCheckFolder(production);
    const folderRel = `${item.dir}/${folder}`;
    const dir = yield* ws.abs(folderRel);

    const published = Option.match(live, {
      onNone: () => false,
      onSome: (doc) => doc.published,
    });

    const outputExists =
      film !== undefined && published ? yield* ws.exists(`${item.dir}/${film.output}`) : false;

    const compared = film !== undefined && published && outputExists;
    const notes: string[] = [];
    let shots = checks;

    if (compared && film !== undefined) {
      const results = yield* Effect.forEach(
        framed.map((target, index) => ({ target, check: checks[index] })),
        ({ target, check }) =>
          Effect.gen(function* () {
            if (check === undefined || check.time === undefined)
              return { shot: target.id, pair: undefined, note: undefined };

            const result = yield* renderPair(
              item,
              folder,
              target.number,
              film.output,
              target.styleFrame,
              check.time,
            );

            return { shot: target.id, pair: result.pair, note: result.note };
          }),
      );

      const pairs = new Map(
        results.flatMap((result) =>
          result.pair === undefined ? [] : [[result.shot, result.pair] as const],
        ),
      );

      for (const result of results) if (result.note !== undefined) notes.push(result.note);

      shots = checks.map((check) => {
        const pair = pairs.get(check.shot);

        return pair === undefined ? check : { ...check, pair };
      });
    } else {
      notes.push(RENDER_NOTE);
    }

    const doc: StyleCheckDoc = {
      version: 1,
      production,
      at: yield* nowIso,
      ...(Option.isSome(live) && {
        revision: live.value.revision,
        media: live.value.film.output,
      }),
      checked: true,
      shots,
      notes,
    };

    yield* writeStyleCheck(item, production, doc);

    const keep = new Set(doc.shots.flatMap((shot) => (shot.pair === undefined ? [] : [shot.pair])));

    yield* prunePairs(item, folder, keep);

    return { dir, doc, compared };
  },
  (effect, id) => withItemLock("composition", { id }, effect),
);

export const styleCheckNeeded = Effect.fn("styleCheck.needed")(function* (
  id: string,
  feedbackId: string,
) {
  const item = yield* getItem(id);
  const entry = item.doc.feedback.find((feedback) => feedback.id === feedbackId);
  const creative = entry?.creative;

  const plan =
    creative === undefined || creative.kind !== "produce"
      ? Option.none<Concept>()
      : adoptedPlan(creative);

  if (Option.isNone(plan)) return Option.none<string>();

  const framed = framedShots(plan.value);

  if (framed.length === 0) return Option.none<string>();

  const live = Option.getOrUndefined(yield* liveComposition(item));
  const saved = yield* readStyleCheck(item, feedbackId);

  if (Option.exists(saved, (doc) => doc.checked === true && describesLive(doc, live)))
    return Option.none<string>();

  if (Option.exists(saved, (doc) => doc.checked === true))
    return Option.some(
      `The film changed since the last style frame check. Call check_style_frames with feedbackId ${feedbackId} again before resolving.`,
    );

  return Option.some(
    `Call check_style_frames with feedbackId ${feedbackId} before resolving to compare the film with its style frames and fix unintended differences.`,
  );
});
