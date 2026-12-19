import { expect, test } from "bun:test";

import { Result } from "effect";

import { applyCanvasEdit, type CanvasEdit, type CanvasRequest } from "../src/core/canvasChange.ts";
import type { CanvasItem, PlanningCanvas } from "../src/core/planningCanvas.ts";

const request = (selected: string[], revision = 0): CanvasRequest => ({ selected, revision });

const note = (id: string, text = id, x = 0, y = 0, rev?: number): CanvasItem => ({
  id,
  kind: "note",
  x,
  y,
  text,
  ...(rev !== undefined && { rev }),
});

const edit = (ops: CanvasEdit["ops"]): CanvasEdit => ({ ops });

test("skips adding a note whose trimmed text already exists unless the edit removed that note", () => {
  const existing = note("existing", "Title", 0, 0, 1);
  const canvas: PlanningCanvas = { items: [existing] };

  const duplicate = Result.getOrThrow(
    applyCanvasEdit({
      canvas,
      request: request([], 1),
      edit: edit([
        { op: "add", note: { x: 40, y: 40, text: "  Title  " } },
        { op: "add", note: { x: 40, y: 40, text: "Body" } },
      ]),
      feedback: "Tidy",
      stamp: 2,
      at: "t",
    }),
  );

  expect(duplicate.canvas.items.map((item) => item.id)).toEqual(["existing", "tidy-note-1"]);
  expect(duplicate.applied).toEqual({
    changed: [],
    added: ["tidy-note-1"],
    removed: [],
    skipped: [{ id: "existing", reason: "a note with this text is already on the canvas" }],
    replay: false,
  });

  const replaced = Result.getOrThrow(
    applyCanvasEdit({
      canvas,
      request: request([], 1),
      edit: edit([
        { op: "remove", id: "existing" },
        { op: "add", note: { x: 40, y: 40, text: "Title" } },
      ]),
      feedback: "Tidy",
      stamp: 2,
      at: "t",
    }),
  );

  expect(replaced.canvas.items.map((item) => item.id)).toEqual(["tidy-note-1"]);
  expect(replaced.applied).toEqual({
    changed: [],
    added: ["tidy-note-1"],
    removed: ["existing"],
    skipped: [],
    replay: false,
  });

  const full: PlanningCanvas = {
    items: Array.from({ length: 400 }, (_, i) =>
      i === 0 ? note("existing", "Title") : note(`n${i}`),
    ),
  };

  const capped = Result.getOrThrow(
    applyCanvasEdit({
      canvas: full,
      request: request([], 0),
      edit: edit([{ op: "add", note: { x: 0, y: 0, text: "Title" } }]),
      feedback: "Tidy",
      stamp: 1,
      at: "t",
    }),
  );

  expect(capped.canvas).toBe(full);
  expect(capped.applied.skipped).toEqual([
    { id: "existing", reason: "a note with this text is already on the canvas" },
  ]);
});
