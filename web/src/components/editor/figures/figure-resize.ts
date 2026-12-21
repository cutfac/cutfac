import { figureBounds, resizeBox, scaleFigures } from "../../../../../src/core/figureGeometry.ts";
import type { BindLookup, FigureGeom, Point, Rect } from "../../../../../src/core/figureModel.ts";
import type { Measure } from "../../../../../src/core/figureOutline.ts";
import type { Modifiers } from "./figure-input.ts";
import { unionBounds } from "./figure-move.ts";

export type ResizeHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export const BOX_HANDLES: readonly ResizeHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export const TEXT_HANDLES: readonly ResizeHandle[] = ["e", "w"];

export function handlesFor(figures: readonly FigureGeom[]): readonly ResizeHandle[] {
  const [only, ...rest] = figures;

  if (only === undefined) return [];

  if (rest.length === 0) {
    if (only.kind === "text") return TEXT_HANDLES;

    if (only.kind === "arrow" || only.kind === "line") return [];
  }

  return BOX_HANDLES;
}

export function selectionBounds(
  figures: readonly FigureGeom[],
  lookup: BindLookup,
  measure?: Measure,
): Rect | undefined {
  return unionBounds(figures.map((geom) => figureBounds(geom, lookup, measure)));
}

export function handlePoint(bounds: Rect, handle: ResizeHandle): Point {
  const x = handle.includes("w") ? 0 : handle.includes("e") ? 1 : 0.5;
  const y = handle.includes("n") ? 0 : handle.includes("s") ? 1 : 0.5;

  return { x: bounds.x + bounds.w * x, y: bounds.y + bounds.h * y };
}

export interface ResizeInput {
  readonly figures: readonly FigureGeom[];
  readonly handle: ResizeHandle;
  /** Bounds of the figures at the press. */
  readonly from: Rect;
  readonly delta: Point;
  readonly mods: Modifiers;
  /** Narrowest wrap width for a single text. */
  readonly minText: number;
}

export function resizeFigures(input: ResizeInput): readonly FigureGeom[] {
  const { figures, handle, from, delta, mods } = input;
  const [only, ...rest] = figures;

  if (only === undefined) return figures;

  if (rest.length === 0 && only.kind === "text") {
    const side = handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0;

    if (side === 0) return figures;
    const w = Math.max(input.minText, from.w + side * delta.x * (mods.alt ? 2 : 1));
    const x = mods.alt ? from.x + (from.w - w) / 2 : side === 1 ? from.x : from.x + from.w - w;

    return [{ ...only, x, w }];
  }

  const options = { keepAspect: mods.shift, fromCenter: mods.alt, min: 1 };

  if (rest.length === 0 && (only.kind === "rect" || only.kind === "ellipse"))
    return [{ ...only, ...resizeBox(from, handle, delta, options) }];

  return scaleFigures(figures, from, resizeBox(from, handle, delta, options));
}
