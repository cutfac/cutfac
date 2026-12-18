import { Schema } from "effect";

import { LiveComposition } from "./composition.ts";
import { describe } from "./schemaFields.ts";

export const PartSide = Schema.Literals(["mine", "theirs"]);

export const PartRange = Schema.Struct({ from: Schema.Finite, until: Schema.Finite });

const PartLayer = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["text", "box", "image"]),
  mine: Schema.optional(Schema.String),
  theirs: Schema.optional(Schema.String),
});

export const PartItem = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["conflict", "edge"]),
  part: Schema.Literals(["shot", "footage", "voice", "look", "layer", "order", "music"]),
  scene: Schema.String,
  layer: Schema.optional(PartLayer),
  mine: Schema.optional(PartRange),
  theirs: Schema.optional(PartRange),
  choice: PartSide,
});

export type PartItem = typeof PartItem.Type;

export const PartBlock = Schema.Literals([
  "format",
  "order",
  "ambiguous",
  "invalid",
  "file",
  "base",
  "range",
  "media",
]);

export type PartBlock = typeof PartBlock.Type;

const ready = {
  status: Schema.Literal("ready"),
  revision: Schema.String,
  base: Schema.String,
  baseFrom: Schema.Literals(["variant", "before", "request"]),
  range: PartRange,
  rangeFrom: Schema.Literals(["request", "given"]),
  items: Schema.Array(PartItem),
  taken: Schema.Finite,
  outside: Schema.Finite,
  changes: Schema.Array(PartRange),
  cuts: Schema.Array(Schema.Finite).annotate(
    describe(
      "frames of the current film where split cuts first; with split the cuts it made, else the ones it would make",
    ),
  ),
};

const PartUnavailable = Schema.Struct({
  status: Schema.Literal("unavailable"),
  reason: PartBlock,
  message: Schema.String,
});

/** What `preview_variant_part` returns: the preview without its film. */
export const PartSummary = Schema.Union([Schema.Struct(ready), PartUnavailable]);

/** What the board's merge preview returns, with the film to show while the user decides. */
export const PartPreview = Schema.Union([
  Schema.Struct({ ...ready, film: LiveComposition }),
  PartUnavailable,
]);

export type PartPreview = typeof PartPreview.Type;
