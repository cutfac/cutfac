import { Schema } from "effect";

import { describe } from "./schemaFields.ts";

export const ShotRef = Schema.Struct({
  production: Schema.NonEmptyString.annotate(
    describe("the production request whose approved storyboard made this film"),
  ),
  shot: Schema.NonEmptyString.annotate(describe("the storyboard shot ID, also the scene ID")),
  number: Schema.Int.check(Schema.isGreaterThan(0)).annotate(
    describe("the shot's 1-based number in that storyboard"),
  ),
}).annotate(
  describe(
    "the storyboard cut the user picked in the editor's storyboard strip; read its intent, line, visual and style frame from the production request",
  ),
);

export type ShotRef = typeof ShotRef.Type;
