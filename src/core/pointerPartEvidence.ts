import { type Crypto, Effect, Option, Schema } from "effect";

import { resolveAnchor } from "./clipSelection.ts";
import { type Composition, type FrameRange, secondsAt, totalFrames } from "./composition.ts";
import { fileKey } from "./fileName.ts";
import { cutsNow } from "./pointerCuts.ts";
import { isWholeVersion } from "./pointerParts.ts";
import { type ItemPointer, type PointerObservation, type PointerPart, Region } from "./schema.ts";
import { ShotRef } from "./shotRef.ts";
import type { WorkspaceService } from "./workspace.ts";

export const PartEvidence = Schema.Struct({
  key: Schema.String,
  timecode: Schema.optionalKey(Schema.Finite),
  end: Schema.optionalKey(Schema.Finite),
  region: Schema.optionalKey(Region),
  shot: Schema.optionalKey(ShotRef),
  revision: Schema.String,
  frames: Schema.optionalKey(Schema.Struct({ from: Schema.Finite, until: Schema.Finite })),
  excerpt: Schema.optionalKey(Schema.String),
  frame: Schema.optionalKey(Schema.String),
  now: Schema.Union([
    Schema.Struct({ state: Schema.Literal("at"), start: Schema.Finite, end: Schema.Finite }),
    Schema.Struct({ state: Schema.Literals(["gone", "unknown"]) }),
  ]),
});

export type PartEvidence = typeof PartEvidence.Type;

export const observationFor = (
  pointer: ItemPointer | undefined,
  seen: PointerObservation | undefined,
) =>
  Option.filter(
    Option.fromUndefinedOr(seen),
    (entry) => entry.id === pointer?.item.id && entry.key === pointer.part?.key,
  );

export interface CurrentFilm {
  readonly film: Composition;
  readonly revision: Effect.Effect<Option.Option<string>, never, Crypto.Crypto>;
}

const location = Effect.fnUntraced(function* (
  current: Option.Option<CurrentFilm>,
  part: PointerPart,
  anchor: PointerObservation["anchor"],
): Effect.fn.Return<PartEvidence["now"], never, Crypto.Crypto> {
  if (Option.isNone(current)) return { state: "unknown" };
  const { film, revision } = current.value;

  if (isWholeVersion(part))
    return Option.contains(yield* revision, part.revision)
      ? { state: "at", start: 0, end: secondsAt(film.fps, totalFrames(film)) }
      : { state: "unknown" };

  const position = (range: Option.Option<FrameRange>): PartEvidence["now"] => {
    if (Option.isNone(range)) return { state: "gone" };

    return {
      state: "at",
      start: secondsAt(film.fps, range.value.from),
      end: secondsAt(film.fps, range.value.until),
    };
  };

  if (part.shot !== undefined) return position(cutsNow(film, part.shot));

  if (anchor === undefined) return { state: "unknown" };

  return position(Option.map(resolveAnchor(film, anchor), (resolved) => resolved.range));
});

const requestFile = Schema.is(
  Schema.String.check(Schema.isPattern(/^edits\/[\w-]+\/pointers\/[\w-]+\/[\w.]+$/)),
);

export const partFile = (
  ws: WorkspaceService,
  dir: string,
  key: string,
  evidence: PointerObservation["evidence"],
  kind: "frame" | "excerpt",
) => {
  const path = evidence?.[kind];
  const name = kind === "frame" ? "frame.jpg" : "excerpt.json";

  if (!requestFile(path) || !path.endsWith(`/${fileKey(key)}/${name}`))
    return Effect.succeed(Option.none<string>());

  return Effect.option(ws.regularFile(`${dir}/${path}`));
};

export const partEvidence = Effect.fn("pointerEvidence.part")(function* (
  ws: WorkspaceService,
  dir: string,
  part: PointerPart,
  seen: PointerObservation | undefined,
  current: Option.Option<CurrentFilm>,
) {
  const { key, revision, timecode, end, region, shot } = part;
  const excerpt = yield* partFile(ws, dir, key, seen?.evidence, "excerpt");
  const frame = yield* partFile(ws, dir, key, seen?.evidence, "frame");

  return {
    key,
    revision,
    ...(timecode !== undefined && { timecode }),
    ...(end !== undefined && { end }),
    ...(region !== undefined && { region }),
    ...(shot !== undefined && { shot }),
    ...(seen?.frames !== undefined && { frames: seen.frames }),
    ...(Option.isSome(excerpt) && { excerpt: excerpt.value }),
    ...(Option.isSome(frame) && { frame: frame.value }),
    now: yield* location(current, part, seen?.anchor),
  } satisfies PartEvidence;
});
