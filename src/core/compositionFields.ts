import { Schema } from "effect";

import { measure, type FrameCount, type SceneFrame } from "./compositionTime.ts";

export const integer = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

export const unit = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

export const name = Schema.NonEmptyString.check(
  Schema.isMaxLength(96),
  Schema.isPattern(/^[\p{L}\p{N}_-]+$/u),
);

export const color = Schema.String.check(Schema.isPattern(/^#[\da-fA-F]{6}$/u));

export const point = integer(-16384, 16384);

export const localFile = Schema.NonEmptyString.check(
  Schema.isMaxLength(512),
  Schema.isPattern(/^(?:[^\s./\\:\p{Cc}][^/\\:\p{Cc}]*\/)*[^\s./\\:\p{Cc}][^/\\:\p{Cc}]*$/u),
);

const frame = measure<SceneFrame>();

const scale = Schema.Finite.check(Schema.isBetween({ minimum: 0.01, maximum: 16 }));

const rotation = Schema.Finite.check(Schema.isBetween({ minimum: -3600, maximum: 3600 }));

export const positionFields = {
  id: name,
  originId: Schema.optionalKey(name),
  x: point,
  y: point,
  toX: Schema.optionalKey(point),
  toY: Schema.optionalKey(point),
  opacity: Schema.optionalKey(unit),
  easing: Schema.optionalKey(
    Schema.Literals(["linear", "easeIn", "easeOut", "easeInOut", "spring"]),
  ),
  from: Schema.optionalKey(frame),
  until: Schema.optionalKey(frame),
  scaleX: Schema.optionalKey(scale),
  scaleY: Schema.optionalKey(scale),
  toScaleX: Schema.optionalKey(scale),
  toScaleY: Schema.optionalKey(scale),
  rotation: Schema.optionalKey(rotation),
  toRotation: Schema.optionalKey(rotation),
  anchorX: Schema.optionalKey(unit),
  anchorY: Schema.optionalKey(unit),
};

export const motion = Schema.optionalKey(
  Schema.Struct({
    from: measure<SceneFrame>(-10_368_000),
    until: frame,
  }),
);

export const size = integer(1, 4096);

export const panel = { ...positionFields, motion, width: size, height: size };

export const count = measure<FrameCount>();
