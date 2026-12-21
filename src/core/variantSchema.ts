import { Schema } from "effect";

import { Count, describe, withDefault } from "./schemaFields.ts";

/** Most versions one request can hold for the user to compare. */
export const MAX_VARIANTS = 4;

/** One take on a request, saved to compare with the others. */
export const Variant = Schema.Struct({
  id: Schema.String,
  revision: Schema.optional(Schema.String),
  base: Schema.optional(
    Schema.String.annotate(
      describe("revision this version was made from; part of it applies against this"),
    ),
  ),
  label: Schema.String.annotate(describe("how this version differs, in a few words")),
  file: Schema.String.annotate(describe("item-relative copy of the media as this version")),
  at: Schema.String,
});

export type Variant = typeof Variant.Type;

/** Versions of one request for the user to compare side by side and pick from. */
export const Variants = Schema.Struct({
  wanted: Schema.optional(Count.annotate(describe("how many versions the user asked for"))),
  media: Schema.optional(
    Schema.String.annotate(describe("the media file the versions are of, once one is saved")),
  ),
  saved: Schema.Array(Variant)
    .annotate(
      describe(
        "versions saved so far; they stay after the user keeps one, to switch to, until the item is done",
      ),
    )
    .pipe(withDefault([])),
  picked: Schema.optional(
    Schema.String.annotate(describe("label of the version the user kept, or last kept if undone")),
  ),
  combined: Schema.optional(
    Schema.String.annotate(
      describe(
        "revision of a film that took only part of the picked version, while that is the result",
      ),
    ),
  ),
  part: Schema.optional(
    Schema.Struct({ start: Schema.Finite, end: Schema.Finite }).annotate(
      describe(
        "seconds of the film the picked version's part was taken from, while combined is the result",
      ),
    ),
  ),
});

export type Variants = typeof Variants.Type;
