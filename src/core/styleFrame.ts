import { Schema } from "effect";

import { dimension, imageFile, imagePlacement, Scene } from "./compositionScene.ts";
import { fileKey } from "./fileName.ts";

export const artworkFolder = (request: string) => "artwork/" + fileKey(request);

const canvas = {
  width: dimension,
  height: dimension,
  background: Scene.fields.background,
};

const saved = Schema.Struct({
  kind: Schema.Literal("image"),
  ...imagePlacement,
  src: imageFile.check(
    Schema.isPattern(/^history\/compositions\/assets\/[a-f0-9]{64}\.(png|webp|jpg|jpeg)$/u),
  ),
});

export const StyleFrame = Schema.Struct({
  ...canvas,
  layers: Schema.Array(saved).check(Schema.isMinLength(1), Schema.isMaxLength(48)),
}).check(
  Schema.makeFilter(({ layers, width, height }) => {
    if (width * height > 4096 * 2160) return "Use a canvas of at most 4096 × 2160 or equivalent";

    if (new Set(layers.map((l) => l.id)).size !== layers.length)
      return "Give each image a unique layer ID";

    return (
      layers.every(
        (l) =>
          l.x + l.width / 2 > 0 &&
          l.x - l.width / 2 < width &&
          l.y + l.height / 2 > 0 &&
          l.y - l.height / 2 < height,
      ) || "Place each layer inside the frame"
    );
  }),
);

export type StyleFrame = typeof StyleFrame.Type;

const layer = Schema.Struct({
  id: imagePlacement.id,
  src: imageFile,
  x: Schema.optionalKey(imagePlacement.x),
  y: Schema.optionalKey(imagePlacement.y),
  width: Schema.optionalKey(imagePlacement.width),
  height: Schema.optionalKey(imagePlacement.height),
});

export const FrameProposal = Schema.Struct({
  ...canvas,
  number: Schema.Int.check(Schema.isGreaterThan(0)),
  layers: Schema.Array(layer).check(Schema.isMinLength(1), Schema.isMaxLength(48)),
  visual: Schema.optionalKey(Schema.String.check(Schema.isPattern(/\S/))),
});

export type FrameProposal = typeof FrameProposal.Type;
