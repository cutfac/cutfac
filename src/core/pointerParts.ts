import { Effect, Option, Schema } from "effect";

import { anchorSelection, selectionFrames } from "./clipSelection.ts";
import { afterFrames, type Composition, frameUntil, timeline, totalFrames } from "./composition.ts";
import { type Revision, currentRevision, openRevision } from "./compositionRevision.ts";
import { Scene } from "./compositionScene.ts";
import { FrameRange, FrameRate } from "./compositionTime.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import { byteLength } from "./fileName.ts";
import type { Item } from "./itemRead.ts";
import { cutInRange } from "./pointerCuts.ts";
import type { PointerPart } from "./schema.ts";
import { storedShot } from "./shotContext.ts";
import type { ShotRef } from "./shotRef.ts";
import { liveTakes } from "./variantTakes.ts";

export const MAX_EXCERPT_BYTES = 512 * 1024;

export const isWholeVersion = (part: Pick<PointerPart, "timecode" | "region" | "shot">) =>
  part.timecode === undefined && part.region === undefined && part.shot === undefined;

/** The scenes of the opened version a part overlaps, as they are in its composition. */
export const PointerExcerpt = Schema.Struct({
  version: Schema.Literal(1),
  item: Schema.String,
  title: Schema.String,
  revision: Schema.String,
  fps: FrameRate,
  width: Schema.Int,
  height: Schema.Int,
  frames: FrameRange,
  assetsRelativeTo: Schema.String,
  scenes: Schema.Array(
    Schema.Struct({ index: Schema.Int, from: Schema.Int, until: Schema.Int, scene: Scene }),
  ),
  truncated: Schema.Boolean,
});

export type PointerExcerpt = typeof PointerExcerpt.Type;

const encodeExcerpt = Schema.encodeEffect(Schema.fromJsonString(PointerExcerpt, { space: 2 }));

type ExcerptHead = Omit<PointerExcerpt, "scenes" | "truncated">;

/** The excerpt as JSON text within MAX_EXCERPT_BYTES, dropping scenes from the end to fit. */
const excerptText = Effect.fnUntraced(function* (head: ExcerptHead, film: Composition) {
  const { frames } = head;

  const scenes = timeline(film).flatMap((shot, index) =>
    shot.from < frames.until && frames.from < shot.until
      ? [{ index, from: shot.from, until: shot.until, scene: shot.scene }]
      : [],
  );

  const text = (kept: number) =>
    encodeExcerpt({
      ...head,
      scenes: scenes.slice(0, kept),
      truncated: kept < scenes.length,
    }).pipe(Effect.orDie);

  const whole = yield* text(scenes.length);

  if (byteLength(whole) <= MAX_EXCERPT_BYTES) return whole;
  const bare = yield* text(0);

  if (byteLength(bare) > MAX_EXCERPT_BYTES)
    return yield* new InvalidRequest({
      message: "That part is too large to keep with the request",
    });

  const fitting = (low: number, high: number, best: string): Effect.Effect<string> => {
    if (low > high) return Effect.succeed(best);
    const middle = Math.floor((low + high) / 2);

    return Effect.flatMap(text(middle), (candidate) =>
      byteLength(candidate) <= MAX_EXCERPT_BYTES
        ? fitting(middle + 1, high, candidate)
        : fitting(low, middle - 1, best),
    );
  };

  return yield* fitting(1, scenes.length - 1, bare);
});

/**
 * The saved film the user was looking at, the current one or a remembered revision, of a video
 * whose current film can be read.
 */
const openedVersion = Effect.fnUntraced(function* (source: Item, title: string, part: PointerPart) {
  const current = yield* currentRevision(source).pipe(
    Effect.orElseSucceed(() => Option.none<Revision>()),
  );

  if (Option.isNone(current))
    return yield* new InvalidRequest({
      message: `Only an editable video can be pointed at in part: ${title}`,
    });
  const live = current.value;

  if (live.revision === part.revision) {
    if (liveTakes(source, live.film.output).has(live.film.output))
      return yield* new Conflict({
        message: `${title} is making versions right now. Drag the part again after one is picked.`,
      });

    return live;
  }

  return yield* openRevision(source, part.revision).pipe(
    Effect.mapError(
      () =>
        new Conflict({
          message: `That version of ${title} can't be opened anymore. Drag the part again.`,
        }),
    ),
  );
});

/**
 * Open the version a part was taken from and place the part in it, reading the source only: no
 * lock, no pin, nothing written under its folder.
 */
export const admitPart = Effect.fn("pointerParts.admit")(function* (
  source: Item,
  title: string,
  part: PointerPart,
) {
  const { film, revision } = yield* openedVersion(source, title, part);
  const target = { start: part.timecode, end: part.end, region: part.region };

  const placed = isWholeVersion(part)
    ? Option.some({ frames: { from: 0, until: afterFrames(0, totalFrames(film)) } })
    : Option.all({
        frames: selectionFrames(film, target),
        anchor: anchorSelection(film, target),
      });

  const changed = () =>
    new Conflict({ message: `That cut of ${title} has changed. Drag it again.` });

  if (Option.isNone(placed))
    return yield* part.shot === undefined
      ? new InvalidRequest({ message: `That part is outside ${title}` })
      : changed();
  const { frames } = placed.value;

  const admitCut = (shot: ShotRef) => {
    // selectionFrames clamps ordinary ranges to the film; a cut must cover the requested end.
    const until =
      part.end === undefined
        ? frames.until
        : Math.max(frames.until, frameUntil(film.fps, part.end));

    return Effect.fromOption(cutInRange(film, shot, { from: frames.from, until })).pipe(
      Effect.flatMap((ref) => storedShot(source, ref)),
      Effect.mapError(changed),
    );
  };

  const normalized = part.shot === undefined ? {} : { shot: yield* admitCut(part.shot) };

  const excerpt = yield* excerptText(
    {
      version: 1,
      item: source.id,
      title,
      revision,
      fps: film.fps,
      width: film.width,
      height: film.height,
      frames,
      assetsRelativeTo: source.dir,
    },
    film,
  );

  return { key: part.key, opened: revision, ...placed.value, ...normalized, excerpt };
});
