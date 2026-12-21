import { Schema } from "effect";

import { ItemPointer, MAX_ITEM_POINTERS } from "./schema.ts";

export const MAX_KEPT_POINTERS = MAX_ITEM_POINTERS;

/** In the item folder, beside item.yaml. */
export const KEPT_FILE = "pointers.json";

const KeptEntry = Schema.Struct({
  pointer: ItemPointer,
  title: Schema.String,
  added: Schema.String,
});

export type KeptEntry = typeof KeptEntry.Type;

/** items/<id>/pointers.json: whole videos every run of this video reads. */
export const KeptPointers = Schema.Struct({
  version: Schema.Literal(1),
  kept: Schema.Array(KeptEntry),
}).check(
  Schema.makeFilter(
    ({ kept }) =>
      kept.every(({ pointer }) => pointer.part === undefined) || "Only whole videos can be kept",
  ),
  Schema.makeFilter(
    ({ kept }) =>
      kept.length <= MAX_KEPT_POINTERS || `A video can keep up to ${MAX_KEPT_POINTERS} videos`,
  ),
  Schema.makeFilter(
    ({ kept }) =>
      new Set(kept.map(({ pointer }) => pointer.item.id)).size === kept.length ||
      "Each video is kept once",
  ),
);

export type KeptPointers = typeof KeptPointers.Type;

export const KeptEntryView = Schema.Struct({
  pointer: ItemPointer,
  title: Schema.String,
  added: Schema.String,
  state: Schema.Literals(["available", "missing", "replaced"]),
});

export type KeptEntryView = typeof KeptEntryView.Type;

export const KeptChange = Schema.Union([
  Schema.Struct({ add: ItemPointer }),
  Schema.Struct({ remove: Schema.NonEmptyString }),
  Schema.Struct({ relink: Schema.Struct({ from: Schema.NonEmptyString, to: ItemPointer }) }),
  Schema.Struct({ reset: Schema.Literal(true) }),
]);

export type KeptChange = typeof KeptChange.Type;
