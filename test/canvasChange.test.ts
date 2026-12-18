import { expect, test } from "bun:test";

import { Result, Schema } from "effect";

import {
  applyCanvasEdit,
  undoCanvasEdit,
  type CanvasEdit,
  type CanvasRequest,
} from "../src/core/canvasChange.ts";
import { slugify } from "../src/core/fileName.ts";
import { CanvasId, type CanvasItem, type PlanningCanvas } from "../src/core/planningCanvas.ts";

const request = (selected: string[], revision = 0): CanvasRequest => ({ selected, revision });

const note = (id: string, text = id, x = 0, y = 0, rev?: number): CanvasItem => ({
  id,
  kind: "note",
  x,
  y,
  text,
  ...(rev !== undefined && { rev }),
});

const row = (id: string, version: string, rev?: number): CanvasItem => ({
  id,
  kind: "row",
  x: 0,
  y: 0,
  version,
  ...(rev !== undefined && { rev }),
});

const reference = (id: string, rev?: number): CanvasItem => ({
  id,
  kind: "reference",
  x: 0,
  y: 0,
  path: "references/logo.png",
  ...(rev !== undefined && { rev }),
});

const shot = {
  id: "shot-1",
  sketch: "open",
  drawing: "strokes",
  visual: "Platform",
  line: "Go",
  purpose: "Opening",
  seconds: 2,
};

const cut = (id: string, rev?: number): CanvasItem => ({
  id,
  kind: "cut",
  x: 0,
  y: 0,
  shot,
  ...(rev !== undefined && { rev }),
});

const edit = (ops: CanvasEdit["ops"]): CanvasEdit => ({ ops });

const refusal = (
  canvas: PlanningCanvas,
  selected: string[],
  revision: number,
  ops: CanvasEdit["ops"],
) => {
  const result = applyCanvasEdit({
    canvas,
    request: request(selected, revision),
    edit: edit(ops),
    feedback: "Clean up",
    stamp: 10,
    at: "2026-01-01T00:00:00.000Z",
  });

  if (Result.isSuccess(result)) throw new Error("Expected the canvas edit to be refused");

  return result.failure;
};

test("refuses unknown ids, unselected targets, wrong kinds, row removal and overflow with actionable messages", () => {
  const canvas: PlanningCanvas = {
    items: [note("a"), note("b"), row("main", "v1"), reference("ref"), cut("cut")],
  };

  const ghost = refusal(canvas, [], 0, [{ op: "move", id: "ghost", x: 1, y: 1 }]).message;
  expect(ghost).toContain("ghost");
  expect(ghost).toContain("existing item id");

  const outside = refusal(canvas, ["a"], 0, [{ op: "move", id: "b", x: 1, y: 1 }]).message;
  expect(outside).toContain("Only change the selected items");
  expect(outside).toContain("Add a note instead of changing b");

  const write = refusal(canvas, [], 0, [{ op: "write", id: "ref", text: "x" }]).message;
  expect(write).toContain("ref");
  expect(write).toContain("not a note");
  expect(write).toContain("rewritten");

  const resize = refusal(canvas, [], 0, [{ op: "resize", id: "main", w: 300, h: 200 }]).message;
  expect(resize).toContain("main");
  expect(resize).toContain("not a note");
  expect(resize).toContain("resized");

  const cutRefusal = refusal(canvas, [], 0, [{ op: "cut", id: "a", line: "x" }]).message;
  expect(cutRefusal).toContain("a");
  expect(cutRefusal).toContain("not a loose cut");

  const removeRow = refusal(canvas, [], 0, [{ op: "remove", id: "main" }]).message;
  expect(removeRow).toContain("main");
  expect(removeRow).toContain("cannot be removed");

  const full: PlanningCanvas = {
    items: Array.from({ length: 400 }, (_, i) => note(`n${i}`)),
  };

  const overflow = refusal(full, [], 0, [
    { op: "add", note: { x: 0, y: 0, text: "one too many" } },
  ]).message;

  expect(overflow).toContain("at most 400");
});

test("the 400-item cap counts removes that run but not skipped stale removes", () => {
  const full: PlanningCanvas = {
    items: Array.from({ length: 400 }, (_, i) => note(`n${i}`)),
  };

  const accepted = Result.getOrThrow(
    applyCanvasEdit({
      canvas: full,
      request: request([], 0),
      edit: edit([
        { op: "remove", id: "n0" },
        { op: "add", note: { x: 0, y: 0, text: "replacement" } },
      ]),
      feedback: "full",
      stamp: 1,
      at: "t",
    }),
  );

  expect(accepted.canvas.items).toHaveLength(400);
  expect(accepted.canvas.items.some((item) => item.id === "n0")).toBe(false);
  expect(accepted.applied).toMatchObject({ added: ["full-note-1"], removed: ["n0"] });

  const staleFull: PlanningCanvas = {
    items: Array.from({ length: 400 }, (_, i) =>
      i === 0 ? note("n0", "n0", 0, 0, 5) : note(`n${i}`),
    ),
  };

  const refused = refusal(staleFull, [], 0, [
    { op: "remove", id: "n0" },
    { op: "add", note: { x: 0, y: 0, text: "replacement" } },
  ]).message;

  expect(refused).toContain("at most 400");
});

test("a long Korean feedback id still yields a unique valid note id at most 96 characters", () => {
  const feedback = "정리해 주세요 ".repeat(25);

  const result = Result.getOrThrow(
    applyCanvasEdit({
      canvas: { items: [] },
      request: request([], 0),
      edit: edit([
        { op: "add", note: { x: 0, y: 0, text: "first" } },
        { op: "add", note: { x: 0, y: 10, text: "second" } },
      ]),
      feedback,
      stamp: 1,
      at: "t",
    }),
  );

  const ids = result.applied.added;
  expect(ids).toHaveLength(2);
  const [first, second] = ids;

  if (first === undefined || second === undefined) throw new Error("Missing note ids");
  expect(first).not.toBe(second);
  expect(first.endsWith("-note-1")).toBe(true);
  expect(second.endsWith("-note-2")).toBe(true);

  for (const id of ids) {
    expect(id.length).toBeLessThanOrEqual(96);
    expect(Schema.is(CanvasId)(id)).toBe(true);
  }
});

test("applies ops in order, generates unique note ids, merges cut fields and stamps touched items", () => {
  const a = note("a", "old", 1, 2, 1);
  const ref = reference("ref", 1);
  const loose = cut("cut", 1);
  const taken = note("clean-up-note-1", "taken", 0, 200, 1);
  const canvas: PlanningCanvas = { items: [a, ref, loose, taken] };
  const feedback = "Clean Up!";

  const result = Result.getOrThrow(
    applyCanvasEdit({
      canvas,
      request: request([], 1),
      edit: edit([
        { op: "move", id: "a", x: 5, y: 6 },
        { op: "write", id: "a", text: "new" },
        { op: "resize", id: "a", w: 300, h: 200 },
        { op: "cut", id: "cut", line: "Changed", seconds: 4 },
        { op: "remove", id: "ref" },
        { op: "add", note: { x: 10, y: 20, text: "idea" } },
        { op: "add", note: { x: 0, y: 0, text: "second", w: 400, h: 300 } },
      ]),
      feedback,
      stamp: 7,
      at: "t",
    }),
  );

  expect(result.applied).toEqual({
    changed: ["a", "cut"],
    added: ["clean-up-note-2", "clean-up-note-3"],
    removed: ["ref"],
    skipped: [],
    replay: false,
  });
  expect(slugify(feedback)).toBe("clean-up");
  expect(result.canvas.items.find((item) => item.id === "a")).toMatchObject({
    x: 5,
    y: 6,
    text: "new",
    w: 300,
    h: 200,
    rev: 7,
  });
  expect(result.canvas.items.find((item) => item.id === "cut")).toMatchObject({
    rev: 7,
    shot: {
      id: "shot-1",
      sketch: "open",
      drawing: "strokes",
      visual: "Platform",
      line: "Changed",
      purpose: "Opening",
      seconds: 4,
    },
  });
  expect(result.canvas.items.some((item) => item.id === "ref")).toBe(false);
  expect(result.canvas.items.find((item) => item.id === "clean-up-note-3")).toMatchObject({
    kind: "note",
    text: "second",
    w: 400,
    h: 300,
    rev: 7,
  });
  expect(result.canvas.items.find((item) => item.id === "clean-up-note-1")).toBe(taken);
  expect(result.record.entries.map((entry) => [entry.id, entry.change])).toEqual([
    ["a", "changed"],
    ["cut", "changed"],
    ["ref", "removed"],
    ["clean-up-note-2", "added"],
    ["clean-up-note-3", "added"],
  ]);
  expect(result.record.entries[0]?.before).toEqual(a);
  expect(result.record.entries[2]?.before).toEqual(ref);
});

test("identical values are no-ops and leave the canvas object unchanged", () => {
  const a = note("a", "same", 5, 6, 2);
  const canvas: PlanningCanvas = { items: [a, cut("cut", 2)] };

  const result = Result.getOrThrow(
    applyCanvasEdit({
      canvas,
      request: request([], 2),
      edit: edit([
        { op: "move", id: "a", x: 5, y: 6 },
        { op: "write", id: "a", text: "same" },
        { op: "resize", id: "a", w: 240, h: 176 },
        { op: "cut", id: "cut", line: shot.line, seconds: shot.seconds },
      ]),
      feedback: "noop",
      stamp: 3,
      at: "t",
    }),
  );

  expect(result.canvas).toBe(canvas);
  expect(result.applied).toMatchObject({ changed: [], added: [], removed: [], skipped: [] });
  expect(result.record.entries).toEqual([]);
});

test("skips an item the board changed after the request once and applies the rest", () => {
  const board = note("board", "b", 0, 0, 5);
  const other = note("other", "o", 1, 1, 1);
  const canvas: PlanningCanvas = { items: [board, other] };

  const result = Result.getOrThrow(
    applyCanvasEdit({
      canvas,
      request: request(["board", "other"], 3),
      edit: edit([
        { op: "move", id: "board", x: 99, y: 99 },
        { op: "write", id: "board", text: "late" },
        { op: "move", id: "other", x: 7, y: 8 },
        { op: "add", note: { x: 2, y: 2, text: "idea" } },
      ]),
      feedback: "fb",
      stamp: 4,
      at: "t",
    }),
  );

  expect(result.canvas.items.find((item) => item.id === "board")).toBe(board);
  expect(result.canvas.items.find((item) => item.id === "other")).toMatchObject({
    x: 7,
    y: 8,
    rev: 4,
  });
  expect(result.applied).toEqual({
    changed: ["other"],
    added: ["fb-note-1"],
    removed: [],
    skipped: [{ id: "board", reason: "changed on the board after the request" }],
    replay: false,
  });
  expect(result.record.skipped).toEqual([
    { id: "board", reason: "changed on the board after the request" },
  ]);
  expect(result.record.entries.map((entry) => entry.id)).toEqual(["other", "fb-note-1"]);
});

const stripRev = (items: readonly CanvasItem[]) =>
  items.map((item) => {
    const { rev: _, ...rest } = item;

    return rest;
  });

test("undo restores removed items at their original index and removes added notes", () => {
  const a = note("a", "A", 0, 0, 1);
  const ref = reference("ref", 1);
  const b = note("b", "B", 100, 100, 1);
  const canvas: PlanningCanvas = { items: [a, ref, b] };

  const appliedResult = Result.getOrThrow(
    applyCanvasEdit({
      canvas,
      request: request([], 1),
      edit: edit([
        { op: "remove", id: "a" },
        { op: "move", id: "b", x: 50, y: 60 },
        { op: "add", note: { x: 5, y: 5, text: "new" } },
      ]),
      feedback: "fb",
      stamp: 2,
      at: "t2",
    }),
  );

  expect(appliedResult.canvas.items.map((item) => item.id)).toEqual(["ref", "b", "fb-note-1"]);

  const undone = Result.getOrThrow(
    undoCanvasEdit(appliedResult.canvas, appliedResult.record, 3, "t3"),
  );

  expect(stripRev(undone.canvas.items)).toEqual(stripRev(canvas.items));
  expect(undone.canvas.items.find((item) => item.id === "a")).toMatchObject({ rev: 3 });
  expect(undone.canvas.items.find((item) => item.id === "b")).toMatchObject({ rev: 3 });
  expect(undone.record.undone).toEqual({ revision: 3, at: "t3", skipped: [] });

  const again = Result.getOrThrow(undoCanvasEdit(undone.canvas, undone.record, 4, "t4"));
  expect(again.canvas).toBe(undone.canvas);
  expect(again.record).toBe(undone.record);
});

test("undo reinserts several removed items at their original indices in ascending order", () => {
  const canvas: PlanningCanvas = {
    items: [
      note("a", "A", 0, 0, 1),
      note("b", "B", 10, 10, 1),
      note("c", "C", 20, 20, 1),
      note("d", "D", 30, 30, 1),
    ],
  };

  const appliedResult = Result.getOrThrow(
    applyCanvasEdit({
      canvas,
      request: request([], 1),
      edit: edit([
        { op: "remove", id: "c" },
        { op: "remove", id: "a" },
      ]),
      feedback: "fb",
      stamp: 2,
      at: "t2",
    }),
  );

  expect(appliedResult.canvas.items.map((item) => item.id)).toEqual(["b", "d"]);

  const undone = Result.getOrThrow(
    undoCanvasEdit(appliedResult.canvas, appliedResult.record, 3, "t3"),
  );

  expect(undone.canvas.items.map((item) => item.id)).toEqual(["a", "b", "c", "d"]);
  expect(stripRev(undone.canvas.items)).toEqual(stripRev(canvas.items));
});

test("adding then removing the same new note leaves no trace and undo is clean", () => {
  const canvas: PlanningCanvas = { items: [note("a", "A", 0, 0, 1)] };

  const appliedResult = Result.getOrThrow(
    applyCanvasEdit({
      canvas,
      request: request([], 1),
      edit: edit([
        { op: "add", note: { x: 5, y: 5, text: "temp" } },
        { op: "remove", id: "fb-note-1" },
      ]),
      feedback: "fb",
      stamp: 2,
      at: "t2",
    }),
  );

  expect(appliedResult.canvas).toBe(canvas);
  expect(appliedResult.applied).toEqual({
    changed: [],
    added: [],
    removed: [],
    skipped: [],
    replay: false,
  });
  expect(appliedResult.record.entries).toEqual([]);

  const undone = Result.getOrThrow(
    undoCanvasEdit(appliedResult.canvas, appliedResult.record, 3, "t3"),
  );

  expect(undone.canvas).toBe(canvas);
  expect(undone.record.undone).toEqual({ revision: 3, at: "t3", skipped: [] });
});

test("undo keeps items the user changed after the agent's change and reports them", () => {
  const canvas: PlanningCanvas = { items: [note("a", "A", 0, 0, 1), note("b", "B", 10, 10, 1)] };

  const appliedResult = Result.getOrThrow(
    applyCanvasEdit({
      canvas,
      request: request([], 1),
      edit: edit([
        { op: "remove", id: "a" },
        { op: "move", id: "b", x: 50, y: 60 },
        { op: "add", note: { x: 5, y: 5, text: "new" } },
      ]),
      feedback: "fb",
      stamp: 2,
      at: "t2",
    }),
  );

  const addedId = appliedResult.applied.added[0]!;

  const changed = appliedResult.canvas.items.map((item) =>
    item.id === "b" || item.id === addedId ? { ...item, rev: 3 } : item,
  );

  const withUserEdit: PlanningCanvas = { items: changed };

  const undone = Result.getOrThrow(undoCanvasEdit(withUserEdit, appliedResult.record, 4, "t4"));

  expect(undone.canvas.items.find((item) => item.id === "b")).toMatchObject({
    x: 50,
    y: 60,
    rev: 3,
  });
  expect(undone.canvas.items.find((item) => item.id === addedId)).toMatchObject({ rev: 3 });
  expect(undone.canvas.items.find((item) => item.id === "a")).toMatchObject({ rev: 4 });
  expect(undone.record.undone?.skipped).toEqual([
    { id: "b", reason: "changed after the agent's change" },
    { id: addedId, reason: "changed after the agent's change" },
  ]);
});
