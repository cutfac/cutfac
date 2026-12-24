import { Schema } from "effect";

declare const unitOfTime: unique symbol;

type Measure<Unit extends string> = number & { readonly [unitOfTime]?: Unit };

export type TimelineFrame = Measure<"timeline">;

export type SceneFrame = Measure<"scene">;

export type SourceFrame = Measure<"source">;

export type FrameCount = Measure<"count">;

export type Frames = TimelineFrame | SceneFrame | SourceFrame | FrameCount;

export type TimeSeconds = Measure<"seconds">;

export type Samples = Measure<"samples">;

export const measure = <T extends Frames>(min = 0, max = 10_368_000) =>
  Schema.Int.check(Schema.isBetween({ minimum: min, maximum: max })).pipe(
    Schema.refine((value): value is T => Number.isSafeInteger(value)),
  );

export const FrameIndex = measure<TimelineFrame>();

export const FrameRate = Schema.Struct({
  num: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 120000 })),
  den: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1001 })),
}).check(
  Schema.makeFilter(
    ({ num, den }) => (num >= den && num <= 120 * den) || "Use 1–120 frames per second",
  ),
);

export type FrameRate = typeof FrameRate.Type;

export const FrameRange = Schema.Struct({ from: FrameIndex, until: FrameIndex }).check(
  Schema.makeFilter((r) => r.from < r.until || "End frame is exclusive and must be after start"),
);

export type FrameRange = typeof FrameRange.Type;

export const secondsAt = (fps: FrameRate, index: Frames): TimeSeconds =>
  (index * fps.den) / fps.num;

export const frameAt = (fps: FrameRate, seconds: TimeSeconds): TimelineFrame =>
  Math.floor((seconds * fps.num) / fps.den + 1e-7);

export const sampleAt = (fps: FrameRate, index: Frames): Samples =>
  Math.round((index * fps.den * 48000) / fps.num);

export const frameUntil = (fps: FrameRate, seconds: TimeSeconds): TimelineFrame =>
  Math.ceil((seconds * fps.num) / fps.den - 1e-7);

export const afterFrames = (start: TimelineFrame, length: FrameCount): TimelineFrame =>
  start + length;

const position = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 10_368_000 }));

/** Coordinates on the original shot, before a split, trim or speed change. */
export const ClipSpan = Schema.Struct({
  id: Schema.NonEmptyString.check(Schema.isMaxLength(96)),
  from: position,
  until: position,
}).check(Schema.makeFilter((span) => span.until > span.from || "Empty clip"));

export type ClipSpan = typeof ClipSpan.Type;

export const SelectionAnchor = Schema.Struct({
  fps: FrameRate,
  spans: Schema.NonEmptyArray(ClipSpan).check(Schema.isMaxLength(256)),
  mark: Schema.optionalKey(ClipSpan),
  layer: Schema.optionalKey(
    Schema.Struct({
      id: Schema.NonEmptyString,
      kind: Schema.Literals(["text", "image", "box", "scene3d"]),
      x: Schema.Finite,
      y: Schema.Finite,
      w: Schema.Finite,
      h: Schema.Finite,
      widthY: Schema.optionalKey(Schema.Finite),
      heightX: Schema.optionalKey(Schema.Finite),
    }),
  ),
});

export type SelectionAnchor = typeof SelectionAnchor.Type;
