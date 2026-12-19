import { Schema } from "effect";

import { Concept } from "./storyboard.ts";

const shotIds = Schema.NonEmptyArray(Schema.NonEmptyString).check(
  Schema.isMaxLength(256),
  Schema.makeFilter((ids) => new Set(ids).size === ids.length || "Pick each cut once"),
);

/**
 * On a production request: apply only these cuts of the request's plan to the current film, whose
 * composition revision the user confirmed. Every other scene and the music stay as they are.
 */
export const Adoption = Schema.Struct({ shots: shotIds, revision: Schema.NonEmptyString });

export type Adoption = typeof Adoption.Type;

/** `plan` is the active row's unsaved draft of `base`, which apply would send; preview reads it when present. */
export const AdoptionPreviewRequest = Schema.Struct({
  base: Schema.NonEmptyString,
  shots: shotIds,
  plan: Schema.optionalKey(Concept),
});

export type AdoptionPreviewRequest = typeof AdoptionPreviewRequest.Type;

const count = Schema.Int.check(Schema.isGreaterThan(0));

const seconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

export const AdoptionCut = Schema.Struct({
  shot: Schema.NonEmptyString,
  number: count,
  scene: count,
  start: seconds,
  end: seconds,
  seconds,
});

export type AdoptionCut = typeof AdoptionCut.Type;

export const AdoptionBlock = Schema.Struct({
  shot: Schema.NonEmptyString,
  number: count,
  reason: Schema.Literals(["missing", "pieces"]),
});

export type AdoptionBlock = typeof AdoptionBlock.Type;

/**
 * What applying the picked cuts would do: the film scenes they replace, cuts that can't be placed,
 * how far later scenes move, which scenes start at another time, cuts whose scene changed in the
 * video after the row was made, and whether music or scene audio stays where it is.
 */
export const AdoptionPreview = Schema.Struct({
  revision: Schema.NonEmptyString,
  cuts: Schema.Array(AdoptionCut),
  blocked: Schema.Array(AdoptionBlock),
  shift: Schema.Finite,
  moved: Schema.Array(count),
  touched: Schema.Array(Schema.NonEmptyString),
  sound: Schema.Boolean,
});

export type AdoptionPreview = typeof AdoptionPreview.Type;
