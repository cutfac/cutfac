import { Schema } from "effect";

import { CanvasCoordinate, CanvasId, MAX_CANVAS_ITEMS, RowPlace } from "./planningCanvas.ts";
import { SketchShot } from "./storyboard.ts";

/** One scene of the current film as a cut of the new row, with the frame its still comes from. */
export const FilmRowShot = Schema.Struct({
  scene: Schema.NonEmptyString,
  frame: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  sketch: SketchShot.fields.sketch,
  drawing: SketchShot.fields.drawing,
  figures: SketchShot.fields.figures,
  visual: SketchShot.fields.visual,
  line: SketchShot.fields.line,
  purpose: SketchShot.fields.purpose,
  artworkFrom: Schema.optionalKey(Schema.NonEmptyString),
});

export type FilmRowShot = typeof FilmRowShot.Type;

export const CanvasMove = Schema.Struct({ id: CanvasId, x: CanvasCoordinate, y: CanvasCoordinate });

/**
 * What the board sends to make a storyboard row from the current film: the production behind the
 * film, the composition revision it saw, where the row goes (and what moves to make room), and one
 * cut per scene in film order.
 */
export const FilmRowRequest = Schema.Struct({
  production: Schema.NonEmptyString,
  revision: Schema.NonEmptyString,
  row: RowPlace,
  moves: Schema.optionalKey(Schema.Array(CanvasMove).check(Schema.isMaxLength(MAX_CANVAS_ITEMS))),
  title: Schema.String.check(Schema.isPattern(/\S/)),
  why: Schema.String.check(Schema.isPattern(/\S/)),
  shots: Schema.Array(FilmRowShot).check(Schema.isMinLength(1), Schema.isMaxLength(256)),
});

export type FilmRowRequest = typeof FilmRowRequest.Type;
