import { Schema } from "effect";

import {
  Bend,
  Binding,
  CanvasCoordinate,
  CanvasId,
  FigureExtent,
  FigureLabel,
  figureStyleFields,
  Point,
  StandaloneText,
} from "./canvasFigure.ts";
import { ArrowMotion, FigureFill } from "./figureModel.ts";
import { MAX_CANVAS_ITEMS, NoteHeight, NoteText, NoteWidth } from "./planningCanvas.ts";
import { describe } from "./schemaFields.ts";
import { SketchShot } from "./storyboard.ts";

const freeEnd = Schema.Struct({ ...Point.fields, to: Schema.optionalKey(Schema.Never) }).annotate({
  identifier: "FreeEnd",
});

const TerminalInput = Schema.Union([
  Schema.Struct({
    to: Binding.fields.to,
    at: Binding.fields.at,
    x: Schema.optionalKey(CanvasCoordinate),
    y: Schema.optionalKey(CanvasCoordinate),
  }).annotate(
    describe(
      "Bind to an item id or {row, cut: shot id}; optional at aims at fractions of its box.",
    ),
  ),
  freeEnd,
]).annotate({ identifier: "ArrowEnd" });

export type TerminalInput = typeof TerminalInput.Type;

const figure = { id: Schema.optionalKey(CanvasId), ...figureStyleFields };

const fill = Schema.optionalKey(FigureFill);

const bend = Schema.optionalKey(Bend);

export const FigureInput = Schema.Union([
  Schema.Struct({
    ...figure,
    kind: Schema.Literals(["rect", "ellipse"]),
    ...Point.fields,
    w: FigureExtent,
    h: FigureExtent,
    fill,
    text: FigureLabel,
  }),
  Schema.Struct({
    ...figure,
    kind: Schema.Literal("text"),
    ...Point.fields,
    text: StandaloneText,
    w: Schema.optionalKey(FigureExtent),
  }),
  Schema.Struct({
    ...figure,
    kind: Schema.Literal("arrow"),
    motion: Schema.optionalKey(ArrowMotion),
    start: TerminalInput,
    end: TerminalInput,
    bend,
    text: FigureLabel,
  }),
  Schema.Struct({ ...figure, kind: Schema.Literal("line"), start: freeEnd, end: freeEnd, bend }),
]);

export type FigureInput = typeof FigureInput.Type;

export const CanvasEditOp = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("add"),
    note: Schema.Struct({
      ...Point.fields,
      text: NoteText,
      w: Schema.optionalKey(NoteWidth),
      h: Schema.optionalKey(NoteHeight),
    }),
  }).annotate(describe("add a note, for example a label over a group")),
  Schema.Struct({ op: Schema.Literal("add"), figure: FigureInput }).annotate(
    describe("draw in canvas units; give the figure an id to bind arrows to it later in these ops"),
  ),
  Schema.Struct({ op: Schema.Literal("move"), id: CanvasId, ...Point.fields }).annotate(
    describe("move the visible top-left to x, y; bound ends stay attached"),
  ),
  Schema.Struct({
    op: Schema.Literal("resize"),
    id: CanvasId,
    w: FigureExtent,
    h: Schema.optionalKey(FigureExtent),
  }).annotate(
    describe("w and h for a note (120–1600 × 80–1600), rect or ellipse; w only for text"),
  ),
  Schema.Struct({ op: Schema.Literal("write"), id: CanvasId, text: NoteText }).annotate(
    describe(
      "replace a note's text or a figure's text or label (up to 2000 characters on figures)",
    ),
  ),
  Schema.Struct({
    op: Schema.Literal("style"),
    id: CanvasId,
    ...figureStyleFields,
    fill,
    motion: Schema.optionalKey(Schema.NullOr(ArrowMotion)),
  }).annotate(
    describe("restyle a figure; fill only on rect/ellipse, motion only on arrows (null clears it)"),
  ),
  Schema.Struct({
    op: Schema.Literal("connect"),
    id: CanvasId,
    start: Schema.optionalKey(TerminalInput),
    end: Schema.optionalKey(TerminalInput),
    bend,
  }).annotate(describe("change an arrow or line; absolute x/y frees an end, only arrows bind")),
  Schema.Struct({
    op: Schema.Literal("cut"),
    id: CanvasId,
    visual: Schema.optionalKey(SketchShot.fields.visual),
    line: Schema.optionalKey(SketchShot.fields.line),
    purpose: Schema.optionalKey(SketchShot.fields.purpose),
    seconds: Schema.optionalKey(SketchShot.fields.seconds),
  }).annotate(describe("rewrite a loose cut's visual, line, purpose or seconds")),
  Schema.Struct({ op: Schema.Literal("remove"), id: CanvasId }).annotate(
    describe("remove a note, figure, reference or loose cut; bound ends stay in place"),
  ),
]);

export type CanvasEditOp = typeof CanvasEditOp.Type;

export const CanvasEdit = Schema.Struct({
  ops: Schema.Array(CanvasEditOp).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_CANVAS_ITEMS),
  ),
});

export type CanvasEdit = typeof CanvasEdit.Type;
