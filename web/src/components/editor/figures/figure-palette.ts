import type { FigureColor, FigureFill } from "../../../../../src/core/figureModel.ts";
import type { FigureSpaceKey } from "./figure-contract.ts";

export type InkSpace = FigureSpaceKey["kind"];

/**
 * A dark band under cut ink. It is painted opaque inside an element at `opacity`, since a
 * translucent paint darkens wherever two glyphs' outlines overlap.
 */
export interface FigureHalo {
  readonly color: string;
  readonly opacity: string;
  /** Space units the band reaches past a stroke or glyph edge. */
  readonly spread: number;
}

const CUT_HALO: FigureHalo = {
  color: "var(--figure-cut-halo)",
  opacity: "var(--figure-cut-halo-opacity)",
  spread: 2,
};

const cutInk = (color: FigureColor, space: InkSpace) => space === "cut" && color === "ink";

export const figureStroke = (color: FigureColor, space: InkSpace): string =>
  cutInk(color, space) ? "var(--figure-cut-ink)" : `var(--figure-${color})`;

export const figureHalo = (color: FigureColor, space: InkSpace): FigureHalo | undefined =>
  cutInk(color, space) ? CUT_HALO : undefined;

export function figureFill(color: FigureColor, fill: FigureFill, space: InkSpace): string {
  const stroke = figureStroke(color, space);

  switch (fill) {
    case "none":
      return "none";
    case "semi":
      return `color-mix(in oklab, ${stroke} 18%, transparent)`;
    case "solid":
      return cutInk(color, space)
        ? stroke
        : `color-mix(in oklab, ${stroke} 38%, var(--background))`;
  }
}
