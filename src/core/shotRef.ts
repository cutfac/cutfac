import { Schema } from "effect";

import { describe } from "./schemaFields.ts";

const shotId = Schema.NonEmptyString.annotate(
  describe("the storyboard shot ID, also the scene ID"),
);

const shotNumber = Schema.Int.check(Schema.isGreaterThan(0)).annotate(
  describe("the shot's 1-based number in that storyboard"),
);

const position = Schema.Int.check(Schema.isGreaterThan(0));

export const ShotRef = Schema.Struct({
  production: Schema.NonEmptyString.annotate(
    describe("the production request whose approved storyboard made this film"),
  ),
  shot: shotId,
  number: shotNumber,
  rest: Schema.optionalKey(
    Schema.Array(Schema.Struct({ shot: shotId, number: shotNumber }))
      .check(Schema.isMinLength(1), Schema.isMaxLength(255))
      .annotate(
        describe(
          "the other storyboard cuts in the marked range after the first, in film order, when the user picked several cuts",
        ),
      ),
  ),
  piece: Schema.optionalKey(
    Schema.Struct({ index: position, count: position.check(Schema.isGreaterThan(1)) }).annotate(
      describe(
        "which piece of this cut the range marks, 1-based, when other footage now splits the cut apart in the film",
      ),
    ),
  ),
})
  .check(
    Schema.makeFilter(
      ({ shot, rest, piece }) =>
        ((rest === undefined || piece === undefined) &&
          (piece === undefined || piece.index <= piece.count) &&
          (rest === undefined ||
            new Set([shot, ...rest.map((entry) => entry.shot)]).size === rest.length + 1)) ||
        "Name each cut once, and mark either several cuts or one piece of a cut",
    ),
  )
  .annotate(
    describe(
      "the storyboard cut the user picked in the editor's storyboard strip; read its intent, line, visual and style frame from the production request",
    ),
  );

export type ShotRef = typeof ShotRef.Type;

/** Every cut a reference names, the first one and then the rest in film order. */
export const shotsOf = (ref: ShotRef) => [
  { shot: ref.shot, number: ref.number },
  ...(ref.rest ?? []),
];
