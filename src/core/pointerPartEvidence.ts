import { Effect, Option, Schema } from "effect";

import { resolveAnchor } from "./clipSelection.ts";
import { type Composition, secondsAt } from "./composition.ts";
import { fileKey } from "./fileName.ts";
import { type ItemPointer, type PointerObservation, type PointerPart, Region } from "./schema.ts";
import type { WorkspaceService } from "./workspace.ts";

export const PartEvidence = Schema.Struct({
  key: Schema.String,
  timecode: Schema.optionalKey(Schema.Finite),
  end: Schema.optionalKey(Schema.Finite),
  region: Schema.optionalKey(Region),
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

function location(
  film: Option.Option<Composition>,
  anchor: PointerObservation["anchor"],
): PartEvidence["now"] {
  if (Option.isNone(film) || anchor === undefined) return { state: "unknown" };
  const current = resolveAnchor(film.value, anchor);

  if (Option.isNone(current)) return { state: "gone" };

  const { range } = current.value;

  return {
    state: "at",
    start: secondsAt(film.value.fps, range.from),
    end: secondsAt(film.value.fps, range.until),
  };
}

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
  { key, revision, timecode, end, region }: PointerPart,
  seen: PointerObservation | undefined,
  film: Option.Option<Composition>,
) {
  const excerpt = yield* partFile(ws, dir, key, seen?.evidence, "excerpt");
  const frame = yield* partFile(ws, dir, key, seen?.evidence, "frame");

  return {
    key,
    revision,
    ...(timecode !== undefined && { timecode }),
    ...(end !== undefined && { end }),
    ...(region !== undefined && { region }),
    ...(seen?.frames !== undefined && { frames: seen.frames }),
    ...(Option.isSome(excerpt) && { excerpt: excerpt.value }),
    ...(Option.isSome(frame) && { frame: frame.value }),
    now: location(film, seen?.anchor),
  } satisfies PartEvidence;
});
