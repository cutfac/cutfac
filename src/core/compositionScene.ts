import { Schema } from "effect";

import {
  color,
  count,
  integer,
  localFile,
  motion,
  name,
  panel,
  point,
  positionFields,
  size,
  unit,
} from "./compositionFields.ts";
import { Scene3D, scene3dCapacity } from "./compositionScene3d.ts";
import { ClipSpan, measure, type FrameCount, type SourceFrame } from "./compositionTime.ts";

export { color, localFile, name } from "./compositionFields.ts";

export { Scene3D };

export type Scene3DLayer = Scene3D;

export const dimension = integer(16, 4096).check(Schema.isMultipleOf(2));

export const imageFile = localFile.check(Schema.isPattern(/\.(png|webp|jpe?g)$/iu));

export const imagePlacement = { id: name, x: point, y: point, width: size, height: size };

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

const radius = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 2048 }));

const gradientAngle = Schema.Finite.check(Schema.isBetween({ minimum: -360, maximum: 360 }));

const borderWidth = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 128 }));

const shadowBlur = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 256 }));

const shadowOffset = Schema.Finite.check(Schema.isBetween({ minimum: -512, maximum: 512 }));

const Grade = Schema.Struct({
  exposure: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: -4, maximum: 4 }))),
  contrast: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 3 }))),
  saturation: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 3 }))),
  temperature: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: -1, maximum: 1 })),
  ),
  tint: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: -1, maximum: 1 }))),
  vignette: Schema.optionalKey(unit),
});

const Blur = Schema.Struct({
  radius: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 64 })),
});

export const Visual = Schema.Union([
  Caption,
  Schema.Struct({
    ...panel,
    kind: Schema.Literal("box"),
    color,
    radius: Schema.optionalKey(radius),
    gradient: Schema.optionalKey(
      Schema.Struct({
        to: color,
        angle: Schema.optionalKey(gradientAngle),
      }),
    ),
    border: Schema.optionalKey(
      Schema.Struct({
        color,
        width: borderWidth,
      }),
    ),
    shadow: Schema.optionalKey(
      Schema.Struct({
        color,
        blur: shadowBlur,
        offsetX: Schema.optionalKey(shadowOffset),
        offsetY: Schema.optionalKey(shadowOffset),
        opacity: Schema.optionalKey(unit),
      }),
    ),
  }),
  Schema.Struct({
    ...panel,
    kind: Schema.Literal("image"),
    src: imageFile,
    radius: Schema.optionalKey(radius),
    fit: Schema.optionalKey(Schema.Literals(["stretch", "cover", "contain"])),
  }),
  Scene3D,
]).annotate({
  identifier: "Visual",
  message: "Expected a layer whose kind is text, box, image or scene3d",
});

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
  grade: Schema.optionalKey(Grade),
  blur: Schema.optionalKey(Blur),
  video: Schema.optionalKey(footage),
  audio: Schema.optionalKey(voice),
  clipAudio: Schema.optionalKey(footage),
  fadeIn: Schema.optionalKey(count),
  fadeOut: Schema.optionalKey(count),
  fadeInOffset: Schema.optionalKey(count),
  fadeOutOffset: Schema.optionalKey(count),
  layers: Schema.Array(Visual).check(Schema.isMaxLength(48)),
})
  .check(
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

      const visible3d = scene.layers.filter(
        (layer): layer is Scene3D => layer.kind === "scene3d" && layer.opacity !== 0,
      );

      const starts = new Set<number>();

      for (const layer of visible3d) starts.add(layer.from ?? 0);

      for (const begin of starts) {
        if (begin >= scene.frames) continue;

        const active = visible3d.filter(
          (layer) => (layer.from ?? 0) <= begin && begin < (layer.until ?? scene.frames),
        );

        const capacity = scene3dCapacity(active);

        if (capacity !== true) return capacity;
      }

      return true;
    }),
  )
  .annotate({ identifier: "Scene" });

export type Scene = typeof Scene.Type;

export const textHeight = (caption: Caption) =>
  Math.ceil(((caption.text.split("\n").length * 1.25 + 0.5) * caption.size) / 2) * 2;
