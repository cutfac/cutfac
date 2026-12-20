import { Option } from "effect";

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

type Hint = "invalid" | "markHere" | "panHint" | "instructions";

export function canvasHint({
  valid,
  previewing,
  pan,
  hasRows,
  selectedBefore,
}: CanvasHintInput): Option.Option<Hint> {
  if (!valid) return Option.some("invalid");

  if (previewing) return Option.some("markHere");

  if (hasRows && selectedBefore) return Option.none();

  return Option.some(pan ? "panHint" : "instructions");
}
