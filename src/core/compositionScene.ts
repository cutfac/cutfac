import { Schema } from "effect";

import {
  ClipSpan,
  measure,
  type FrameCount,
  type SceneFrame,
  type SourceFrame,
} from "./compositionTime.ts";

const frame = measure<SceneFrame>();

const count = measure<FrameCount>();

const integer = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

const unit = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

const name = Schema.NonEmptyString.check(
  Schema.isMaxLength(96),
  Schema.isPattern(/^[\p{L}\p{N}_-]+$/u),
);

const color = Schema.String.check(Schema.isPattern(/^#[\da-fA-F]{6}$/u));

export const dimension = integer(16, 4096).check(Schema.isMultipleOf(2));

const point = integer(-16384, 16384);

export const localFile = Schema.NonEmptyString.check(
  Schema.isMaxLength(512),
  Schema.isPattern(/^(?:[^\s./\\:\p{Cc}][^/\\:\p{Cc}]*\/)*[^\s./\\:\p{Cc}][^/\\:\p{Cc}]*$/u),
);

const positionFields = {
  id: name,
  originId: Schema.optionalKey(name),
  x: point,
  y: point,
  toX: Schema.optionalKey(point),
  toY: Schema.optionalKey(point),
  opacity: Schema.optionalKey(unit),
  easing: Schema.optionalKey(Schema.Literals(["linear", "easeIn", "easeOut", "easeInOut"])),
  from: Schema.optionalKey(frame),
  until: Schema.optionalKey(frame),
};

const motion = Schema.optionalKey(
  Schema.Struct({
    from: measure<SceneFrame>(-10_368_000),
    until: frame,
  }),
);

export const Caption = Schema.Struct({
  ...positionFields,
  kind: Schema.Literal("text"),
  motion,
  linked: Schema.optionalKey(Schema.Boolean),
  text: Schema.NonEmptyString.check(
    Schema.isMaxLength(600),
    Schema.isPattern(/^[^\p{Cc}]+(?:\n[^\p{Cc}]+){0,4}$/u),
  ),
  size: integer(4, 512),
  color,
});

export type Caption = typeof Caption.Type;

const size = integer(1, 4096);

const panel = { ...positionFields, motion, width: size, height: size };

export const imageFile = localFile.check(Schema.isPattern(/\.(png|webp|jpe?g)$/iu));

export const imagePlacement = { id: name, x: point, y: point, width: size, height: size };

export const Visual = Schema.Union([
  Caption,
  Schema.Struct({ ...panel, kind: Schema.Literal("box"), color }),
  Schema.Struct({
    ...panel,
    kind: Schema.Literal("image"),
    src: imageFile,
  }),
]);

export type Visual = typeof Visual.Type;

const sound = {
  offset: Schema.optionalKey(measure<SourceFrame>()),
  volume: Schema.optionalKey(unit),
};

export const audio = Schema.Struct({
  ...sound,
  src: localFile.check(Schema.isPattern(/\.(mp3|m4a|wav|mp4|webm|mov)$/iu)),
});

const rate = {
  speed: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: 0.25, maximum: 4 }))),
  phase: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1, exclusiveMaximum: true })),
  ),
};

export const voice = Schema.Struct({ ...audio.fields, ...rate });

export const footage = Schema.Struct({
  ...sound,
  ...rate,
  src: localFile.check(Schema.isPattern(/\.(mp4|m4v|webm|mov)$/iu)),
});

export type Track = typeof voice.Type;

export function sourceAt(track: Track | undefined, local: number): SourceFrame {
  return (track?.offset ?? 0) + (track?.phase ?? 0) + local * (track?.speed ?? 1);
}

export function pictureAt(track: Track | undefined, local: number): SourceFrame {
  return Math.floor(sourceAt(track, local) + 1e-7);
}

export const Scene = Schema.Struct({
  id: name,
  clip: Schema.optionalKey(ClipSpan),
  frames: measure<FrameCount>(1, 432000),
  background: color,
  video: Schema.optionalKey(footage),
  audio: Schema.optionalKey(voice),
  clipAudio: Schema.optionalKey(footage),
  fadeIn: Schema.optionalKey(count),
  fadeOut: Schema.optionalKey(count),
  fadeInOffset: Schema.optionalKey(count),
  fadeOutOffset: Schema.optionalKey(count),
  layers: Schema.Array(Visual).check(Schema.isMaxLength(48)),
}).check(
  Schema.makeFilter((scene) => {
    const ids = new Set<string>();

    const start = scene.fadeIn ?? 0;
    const fadeOut = scene.fadeOut ?? 0;
    const left = scene.fadeInOffset ?? 0;
    const right = scene.fadeOutOffset ?? 0;

    if ((left > 0 && left >= start) || (right > 0 && right >= fadeOut))
      return "Invalid fade offset";

    if (scene.clip === undefined && (left > 0 || right > 0))
      return "Only a clipped shot can resume a fade";

    if (scene.clip === undefined && start + fadeOut >= scene.frames)
      return "Leave at least one frame between fades";

    for (const layer of scene.layers) {
      if (ids.has(layer.id)) return `Duplicate layer ${layer.id}`;
      ids.add(layer.id);
      const end = layer.until ?? scene.frames;

      if (
        layer.motion !== undefined &&
        (layer.motion.from > (layer.from ?? 0) ||
          layer.motion.until < end ||
          (scene.clip === undefined &&
            (layer.motion.from < 0 || layer.motion.until > scene.frames)))
      )
        return `Motion must include ${layer.id} and stay inside its scene`;

      if ((layer.from ?? 0) >= end || end > scene.frames)
        return `Layer ${layer.id} must have a non-empty range inside the scene`;
    }

    return true;
  }),
);

export type Scene = typeof Scene.Type;

export const textHeight = (caption: Caption) =>
  Math.ceil(((caption.text.split("\n").length * 1.25 + 0.5) * caption.size) / 2) * 2;
