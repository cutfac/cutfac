import { Schema } from "effect";

import { fileKey } from "./fileName.ts";
import { describe } from "./schemaFields.ts";

export const styleCheckFolder = (production: string) =>
  "review/style-frames/" + fileKey(production);

export const STYLE_CHECK_FILE = "check.json";

const Box = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
}).annotate(describe("center x and y, width and height in canvas pixels"));

export const LAYER_ISSUES = ["missing", "hidden", "replaced", "moved", "resized", "apart"] as const;

export const LayerCheck = Schema.Struct({
  layer: Schema.String.annotate(describe("the style frame layer ID")),
  planned: Box,
  actual: Schema.optionalKey(Box),
  issues: Schema.Array(Schema.Literals(LAYER_ISSUES)).annotate(
    describe(
      "missing: no layer with this ID or artwork in the scene. hidden: not visible at the frame. replaced: matched by ID but not the approved image artwork. moved or resized: off the approved box. apart: it shared a box with another layer in the style frame and no longer does",
    ),
  ),
  apartFrom: Schema.optionalKey(Schema.Array(Schema.String)),
  apartAt: Schema.optionalKey(
    Schema.Struct({
      frame: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate(
        describe("planned frame of the shot where the layers first stopped sharing a box"),
      ),
      time: Schema.Finite.annotate(describe("seconds into the film where that frame plays")),
    }),
  ).annotate(describe("the first frame and time a partner box separated")),
});

export type LayerCheck = typeof LayerCheck.Type;

export const SHOT_STATES = ["matches", "differs", "changed"] as const;

export const ShotCheck = Schema.Struct({
  shot: Schema.NonEmptyString,
  number: Schema.Int.check(Schema.isGreaterThan(0)),
  frame: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate(
    describe(
      "the representative frame, counted from the start of the shot as planned, so it survives splits, speed changes and moves",
    ),
  ),
  by: Schema.Literals(["agent", "user", "auto"]),
  time: Schema.optionalKey(
    Schema.Finite.annotate(describe("seconds into the checked film where that frame plays")),
  ),
  state: Schema.Literals(SHOT_STATES).annotate(
    describe(
      "matches or differs at the representative frame; changed when the cut no longer plays as one continuous part of the film",
    ),
  ),
  layers: Schema.Array(LayerCheck),
  pair: Schema.optionalKey(
    Schema.String.annotate(
      describe("item-relative image: the style frame on the left, the video frame on the right"),
    ),
  ),
  note: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(500)).annotate(
      describe("why a remaining difference is intended"),
    ),
  ),
});

export type ShotCheck = typeof ShotCheck.Type;

export const StyleCheckDoc = Schema.Struct({
  version: Schema.Literal(1),
  production: Schema.NonEmptyString,
  at: Schema.String,
  revision: Schema.optionalKey(Schema.String),
  media: Schema.optionalKey(Schema.String),
  checked: Schema.optionalKey(Schema.Boolean).annotate(
    describe(
      "true when check_style_frames produced this check; absent when only board frame picks were saved",
    ),
  ),
  shots: Schema.Array(ShotCheck),
  notes: Schema.Array(Schema.String),
});

export type StyleCheckDoc = typeof StyleCheckDoc.Type;

export const StyleCheckView = Schema.Struct({
  saved: Schema.NullOr(StyleCheckDoc),
  current: Schema.Array(ShotCheck),
  /** The token of the saved check's bytes, "none" without one, for a frame choice to send back. */
  revision: Schema.String,
});

export type StyleCheckView = typeof StyleCheckView.Type;

export const StyleFrameChoice = Schema.Struct({
  production: Schema.NonEmptyString,
  shot: Schema.NonEmptyString,
  frame: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

export type StyleFrameChoice = typeof StyleFrameChoice.Type;
