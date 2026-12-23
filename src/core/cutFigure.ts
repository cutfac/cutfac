import { Schema } from "effect";

import { Binding, FigureLabel, figureStyleFields, StandaloneText } from "./canvasFigure.ts";
import { ArrowMotion, FigureFill } from "./figureModel.ts";

export const Frac = Schema.Finite.check(Schema.isBetween({ minimum: -0.5, maximum: 1.5 }));

export type Frac = typeof Frac.Type;

export const FracExtent = Schema.Finite.check(Schema.isBetween({ minimum: 0.005, maximum: 2 }));

export type FracExtent = typeof FracExtent.Type;

export const CutFigureId = Schema.NonEmptyString.check(Schema.isMaxLength(64));

export type CutFigureId = typeof CutFigureId.Type;

const point = Schema.Struct({ x: Frac, y: Frac });

export const CutTerminal = Schema.Struct({
  ...point.fields,
  to: Schema.optionalKey(CutFigureId),
  at: Binding.fields.at,
  exact: Binding.fields.exact,
}).annotate({ identifier: "CutTerminal" });

export type CutTerminal = typeof CutTerminal.Type;

const base = { id: CutFigureId, ...figureStyleFields };

export const CutRect = Schema.Struct({
  ...base,
  kind: Schema.Literals(["rect", "ellipse"]),
  ...point.fields,
  w: FracExtent,
  h: FracExtent,
  fill: Schema.optionalKey(FigureFill),
  text: FigureLabel,
});

export type CutRect = typeof CutRect.Type;

export const CutText = Schema.Struct({
  ...base,
  kind: Schema.Literal("text"),
  ...point.fields,
  text: StandaloneText,
  w: Schema.optionalKey(FracExtent),
});

export type CutText = typeof CutText.Type;

const bend = Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: -2, maximum: 2 })));

export const CutArrow = Schema.Struct({
  ...base,
  kind: Schema.Literal("arrow"),
  motion: Schema.optionalKey(ArrowMotion),
  start: CutTerminal,
  end: CutTerminal,
  bend,
  text: FigureLabel,
});

export type CutArrow = typeof CutArrow.Type;

export const CutLine = Schema.Struct({
  ...base,
  kind: Schema.Literal("line"),
  start: point,
  end: point,
  bend,
});

export type CutLine = typeof CutLine.Type;

export const CutFigure = Schema.Union([CutRect, CutText, CutArrow, CutLine]);

export type CutFigure = typeof CutFigure.Type;

export const CutFigures = Schema.Array(CutFigure)
  .check(
    Schema.isMaxLength(64),
    Schema.makeFilter((figures) => {
      const ids = new Set<string>();
      const targets = new Set<string>();

      for (const item of figures) {
        if (ids.has(item.id))
          return `Give each figure in the cut a unique ID; duplicate: ${item.id}`;
        ids.add(item.id);

        if (item.kind !== "arrow" && item.kind !== "line") targets.add(item.id);
      }

      for (const item of figures) {
        if (item.kind !== "arrow") continue;

        for (const { to } of [item.start, item.end]) {
          if (to !== undefined && !targets.has(to))
            return `Arrow ${item.id} must point to a rect, ellipse or text in this cut; invalid target: ${to}`;
        }
      }

      return true;
    }),
  )
  .annotate({ identifier: "CutFigures" });

export type CutFigures = typeof CutFigures.Type;
