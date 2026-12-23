import { Option } from "effect";

import type { CanvasItem } from "../../../src/core/planningCanvas.ts";
import { readStored, writeStored } from "./storage.ts";

const KEY = "cutfac.canvasSelected";

export const hasSelectedBefore = (read = readStored) => read(KEY) === "1";

export const rememberSelection = (write = writeStored) => write(KEY, "1");

interface CanvasHintInput {
  valid: boolean;
  previewing: boolean;
  pan: boolean;
  hasRows: boolean;
  selectedBefore: boolean;
}

export type CanvasHintKind = "invalid" | "markHere" | "panHint" | "instructions";

export interface BlankCanvasHintInput {
  readonly blank: boolean;
  readonly items: readonly Pick<CanvasItem, "kind">[];
  readonly shotCount: number;
  readonly pan: boolean;
  readonly drawing: boolean;
  readonly marking: boolean;
  readonly dropping: boolean;
  readonly previewing: boolean;
  readonly comparing: boolean;
}

export function showBlankCanvasHint({
  blank,
  items,
  shotCount,
  pan,
  drawing,
  marking,
  dropping,
  previewing,
  comparing,
}: BlankCanvasHintInput): boolean {
  return (
    blank &&
    items.length === 0 &&
    shotCount === 0 &&
    !pan &&
    !drawing &&
    !marking &&
    !dropping &&
    !previewing &&
    !comparing
  );
}

export function canvasHint({
  valid,
  previewing,
  pan,
  hasRows,
  selectedBefore,
}: CanvasHintInput): Option.Option<CanvasHintKind> {
  if (!valid) return Option.some("invalid");

  if (previewing) return Option.some("markHere");

  if (hasRows && selectedBefore) return Option.none();

  return Option.some(pan ? "panHint" : "instructions");
}
