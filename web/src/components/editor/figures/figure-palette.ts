import type { FigureColor, FigureFill } from "../../../../../src/core/figureModel.ts";

export const figureStroke = (color: FigureColor): string => `var(--figure-${color})`;

export function figureFill(color: FigureColor, fill: FigureFill): string {
  switch (fill) {
    case "none":
      return "none";
    case "semi":
      return `color-mix(in oklab, ${figureStroke(color)} 18%, transparent)`;
    case "solid":
      return `color-mix(in oklab, ${figureStroke(color)} 38%, var(--background))`;
  }
}
