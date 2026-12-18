import type { CreativeRequest } from "../../../../src/core/creative.ts";
import type { Planning } from "../../../../src/core/planning.ts";
import { canvasOf, rowsOf } from "../../../../src/core/planningCanvas.ts";
import type { Concept, StoryboardEdit } from "../../lib/storyboard.ts";
import type { RowPlace } from "./canvas-board.ts";

export type Payload = { creative: CreativeRequest } | { storyboard: StoryboardEdit };

export function rowPlaceIn(book: Planning, id: string): RowPlace | undefined {
  const row = rowsOf(canvasOf(book)).find((entry) => entry.id === id);

  return row === undefined ? undefined : { id: row.id, x: row.x, y: row.y };
}

export function rowPlan(book: Planning, version: string): Concept | undefined {
  const draft = book.drafts.find((d) => d.base === version && d.value.kind === "board");

  if (draft?.value.kind === "board") return draft.value.plan;
  const saved = book.versions.find((v) => v.id === version);

  return saved?.value.kind === "board" ? saved.value.plan : undefined;
}
