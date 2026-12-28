import { Option, Schema, SchemaGetter } from "effect";

import { ArrowMotion, FigureColor, FigureFill, FigureSize } from "./figureModel.ts";
import type { CanvasItem } from "./planningCanvas.ts";

export const CanvasId = Schema.NonEmptyString.check(Schema.isMaxLength(96)).annotate({
  identifier: "CanvasId",
});

export const CanvasCoordinate = Schema.Finite.check(
  Schema.isBetween({ minimum: -1_000_000, maximum: 1_000_000 }),
).annotate({ identifier: "CanvasCoordinate" });

export const Point = Schema.Struct({ x: CanvasCoordinate, y: CanvasCoordinate });

export type Point = typeof Point.Type;

export const placed = {
  id: CanvasId,
  ...Point.fields,
  /** Planning revision that last changed this item; absent before it was stamped. */
  rev: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
};

export const FigureText = Schema.String.check(Schema.isMaxLength(2000));

export type FigureText = typeof FigureText.Type;

export const StandaloneText = FigureText.check(
  Schema.isPattern(/\S/, { message: "Give a text figure non-empty text." }),
);

const skipBlank = SchemaGetter.transformOptional<string, string>((text) =>
  Option.filter(text, (value) => value.trim() !== ""),
);

export const FigureLabel = Schema.optionalKey(FigureText).pipe(
  Schema.decode({ decode: skipBlank, encode: skipBlank }),
);

export const FigureExtent = Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 20_000 }));

export type FigureExtent = typeof FigureExtent.Type;

export const Unit = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

export type Unit = typeof Unit.Type;

export const BindTarget = Schema.Union([
  CanvasId,
  Schema.Struct({ row: CanvasId, cut: Schema.NonEmptyString }),
]);

export type BindTarget = typeof BindTarget.Type;

export const Binding = Schema.Struct({
  to: BindTarget,
  at: Schema.optionalKey(Schema.Struct({ x: Unit, y: Unit })),
  exact: Schema.optionalKey(Schema.Literal(true)),
});

export type Binding = typeof Binding.Type;

export const Terminal = Schema.Struct({ ...Point.fields, bind: Schema.optionalKey(Binding) });

export type Terminal = typeof Terminal.Type;

export const Bend = Schema.Finite.check(Schema.isBetween({ minimum: -20_000, maximum: 20_000 }));

export type Bend = typeof Bend.Type;

export const figureStyleFields = {
  color: Schema.optionalKey(FigureColor.annotate({ identifier: "FigureColor" })),
  size: Schema.optionalKey(FigureSize.annotate({ identifier: "FigureSize" })),
};

const base = { ...placed, ...figureStyleFields };

const box = {
  w: FigureExtent,
  h: FigureExtent,
  fill: Schema.optionalKey(FigureFill),
  text: FigureLabel,
};

export const CanvasBox = Schema.Struct({
  ...base,
  kind: Schema.Literal("rect"),
  ...box,
});

export type CanvasBox = typeof CanvasBox.Type;

export const CanvasEllipse = Schema.Struct({
  ...base,
  kind: Schema.Literal("ellipse"),
  ...box,
});

export type CanvasEllipse = typeof CanvasEllipse.Type;

export const CanvasRect = Schema.Union([CanvasBox, CanvasEllipse]);

export type CanvasRect = typeof CanvasRect.Type;

export const CanvasText = Schema.Struct({
  ...base,
  kind: Schema.Literal("text"),
  text: StandaloneText,
  w: Schema.optionalKey(FigureExtent),
});

export type CanvasText = typeof CanvasText.Type;

export const CanvasArrow = Schema.Struct({
  ...base,
  kind: Schema.Literal("arrow"),
  motion: Schema.optionalKey(ArrowMotion),
  start: Terminal,
  end: Terminal,
  bend: Schema.optionalKey(Bend),
  text: FigureLabel,
});

export type CanvasArrow = typeof CanvasArrow.Type;

export const CanvasLine = Schema.Struct({
  ...base,
  kind: Schema.Literal("line"),
  start: Point,
  end: Point,
  bend: Schema.optionalKey(Bend),
});

export type CanvasLine = typeof CanvasLine.Type;

export const CanvasFigure = Schema.Union([
  CanvasBox,
  CanvasEllipse,
  CanvasText,
  CanvasArrow,
  CanvasLine,
]);

export type CanvasFigure = typeof CanvasFigure.Type;

export const FigureKind = Schema.Literals(["rect", "ellipse", "text", "arrow", "line"]);

export type FigureKind = typeof FigureKind.Type;

const isFigureKind = Schema.is(FigureKind);

export function isFigure(item: CanvasItem): item is CanvasFigure {
  return isFigureKind(item.kind);
}
