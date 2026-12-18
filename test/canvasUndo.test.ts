import { expect, test } from "bun:test";

import { Effect, Result } from "effect";

import type { CanvasChangeRecord } from "../src/core/canvasChange.ts";
import { applyAgentCanvas } from "../src/core/canvasEdit.ts";
import { undoCanvasEdit } from "../src/core/canvasUndo.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { createItem } from "../src/core/items.ts";
import type { PlanningCanvas } from "../src/core/planningCanvas.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("canvas undo"));

const frame = { sketch: "", visual: "Platform", purpose: "Opening", seconds: 2, line: "Go" };

const concept = {
  title: "Return",
  why: "Waiting",
  shots: [frame, { ...frame, visual: "Steps", line: "Stay" }],
};

const note = (id: string, text = id, x = 0, y = 0) => ({
  id,
  kind: "note" as const,
  x,
  y,
  text,
});

const openBoard = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Return" });
  const { feedback } = yield* requestEdit(item.id, { body: "Plan", creative: { kind: "board" } });

  return yield* resolveEdit(item.id, feedback.id, "Ready", undefined, { concepts: [concept] });
});

test("undo skips a record entry whose before item id differs from the entry id", () => {
  const record: CanvasChangeRecord = {
    feedback: "fb",
    revision: 1,
    at: "2026-01-01T00:00:00.000Z",
    ops: [{ op: "remove", id: "a" }],
    entries: [{ id: "a", change: "removed", index: 0, before: note("b", "removed") }],
    skipped: [],
  };

  const canvas: PlanningCanvas = { items: [note("b", "user item")] };
  const undone = Result.getOrThrow(undoCanvasEdit(canvas, record, 2, "now"));

  expect(undone.canvas.items).toEqual(canvas.items);
  expect(undone.record.undone?.skipped).toEqual([
    { id: "a", reason: "changed after the agent's change" },
  ]);
});

it.effect("canvas-undo refuses to restore past 400 items and keeps the board readable", () =>
  Effect.gen(function* () {
    const item = yield* openBoard();
    const ws = yield* Workspace;
    const book = yield* readPlanning(item);

    const full: PlanningCanvas = {
      items: Array.from({ length: 400 }, (_, i) => note(`n${i}`, `note ${i}`, i, 0)),
    };

    yield* ws.writeText(item.dir + "/planning.json", JSON.stringify({ ...book, canvas: full }));

    const { feedback } = yield* requestEdit(item.id, {
      body: "Clear the first notes",
      canvas: { selected: ["n0", "n1"] },
    });

    const applied = yield* applyAgentCanvas(item.id, feedback.id, feedback.canvas!, {
      ops: [
        { op: "remove", id: "n0" },
        { op: "remove", id: "n1" },
        { op: "add", note: { x: 0, y: 0, text: "agent note" } },
      ],
    });

    const agentNote = applied.added[0]!;
    const undo = () => changePlanning(item.id, { kind: "canvas-undo", feedback: feedback.id });

    yield* changePlanning(item.id, {
      kind: "canvas",
      ops: [{ op: "add", item: note("user-note", "added by the user") }],
    });

    const before = yield* readPlanning(item);

    expect(before.canvas?.items).toHaveLength(400);

    const failure = yield* Effect.flip(undo());

    expect(failure._tag).toBe("InvalidRequest");
    expect(failure.message).toBe(
      "A canvas holds at most 400 items. Remove 1 other item before undoing this change.",
    );

    const after = yield* readPlanning(item);

    expect(after.canvas).toEqual(before.canvas);
    expect(
      after.canvasChanges?.find((entry) => entry.feedback === feedback.id)?.undone,
    ).toBeUndefined();

    yield* changePlanning(item.id, {
      kind: "canvas",
      ops: [{ op: "remove", id: agentNote }],
    });

    const still = yield* Effect.flip(undo());

    expect(still.message).toBe(
      "A canvas holds at most 400 items. Remove 1 other item before undoing this change.",
    );

    yield* changePlanning(item.id, {
      kind: "canvas",
      ops: [{ op: "remove", id: "user-note" }],
    });

    const undone = yield* undo();

    expect(undone.canvas?.items).toHaveLength(400);
    expect(undone.canvas?.items.some((entry) => entry.id === "n0")).toBe(true);
    expect(undone.canvas?.items.some((entry) => entry.id === "n1")).toBe(true);
  }),
);
