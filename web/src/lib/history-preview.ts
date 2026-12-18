import { Option } from "effect";

import type { HistoryDoc } from "../api.ts";
import { redoable, undoable } from "./history.ts";

export interface HistoryPosition {
  readonly output: string;
  readonly revision: string;
}

/**
 * The composition revision Undo or Redo lands on, when the server applies the change directly to
 * the composition this board holds. A leaving version with another revision would first capture an
 * outside draft, and a landing version with none has no saved composition to show.
 */
export function historyTarget(
  history: HistoryDoc,
  command: "undo" | "redo",
  current: HistoryPosition,
): Option.Option<string> {
  const found = command === "undo" ? undoable(history) : redoable(history);

  if (Option.isNone(found)) return Option.none();

  const entry = found.value;

  if (entry.kind !== "media" || entry.media !== current.output) return Option.none();

  const from = history.versions.find((version) => version.id === entry.from);
  const to = history.versions.find((version) => version.id === entry.to);
  const leaving = command === "undo" ? to : from;
  const landing = command === "undo" ? from : to;

  if (leaving?.revision !== current.revision) return Option.none();

  const target = landing?.revision;

  return target === undefined ? Option.none() : Option.some(target);
}
