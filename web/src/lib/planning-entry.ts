import type { Planning } from "../../../src/core/planning.ts";
import { canvasOf, rowsOf, workingRow } from "../../../src/core/planningCanvas.ts";
import type { StoryPick } from "./storyboard.ts";

export interface PlanningEntry {
  readonly pick: StoryPick;
  readonly rowId: string | undefined;
}

/** The version and canvas row the planning canvas opens on from the editor. */
export function planningEntry(book: Planning | undefined): PlanningEntry | undefined {
  if (book === undefined || book.versions.length === 0) return undefined;

  const version =
    book.versions.find((entry) => entry.id === workingRow(book)) ??
    book.versions.find((entry) => entry.id === book.current) ??
    book.versions.findLast((entry) => entry.value.kind === "board") ??
    book.versions.at(-1);

  if (version === undefined) return undefined;

  const row = rowsOf(canvasOf(book)).find((entry) => entry.version === version.id);

  return {
    pick: { id: version.feedbackId, index: version.index, version: version.id },
    rowId: row?.id,
  };
}
