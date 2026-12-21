import type { Point } from "../../../../../src/core/figureModel.ts";

export interface Modifiers {
  readonly shift: boolean;
  readonly alt: boolean;
  /** ⌘ on Apple keyboards, Ctrl elsewhere. */
  readonly mod: boolean;
}

export const NO_MODIFIERS: Modifiers = { shift: false, alt: false, mod: false };

/** Screen pixels; divide by the space's scale (screen px per unit) for space units. */
export const DRAG_THRESHOLD = 4;

export const HIT_MARGIN = 6;

export const SNAP_DISTANCE = 8;

export const HANDLE_SIZE = 8;

export const OUTLINE_WIDTH = 1.5;

export const CENTER_SNAP = 12;

export const STRAIGHTEN_DISTANCE = 6;

export function modifiersOf(event: {
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}): Modifiers {
  return { shift: event.shiftKey, alt: event.altKey, mod: event.metaKey || event.ctrlKey };
}

export const distance = (a: Point, b: Point): number => Math.hypot(b.x - a.x, b.y - a.y);

export const pastThreshold = (from: Point, to: Point): boolean =>
  distance(from, to) >= DRAG_THRESHOLD;
