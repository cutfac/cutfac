import { expect, test } from "bun:test";

import { Result } from "effect";

import { applyCanvasEdit, type CanvasEdit, type CanvasRequest } from "../src/core/canvasChange.ts";
import { canvasFingerprints } from "../src/core/canvasFingerprint.ts";
import { undoCanvasEdit } from "../src/core/canvasUndo.ts";
import type { CanvasItem, PlanningCanvas } from "../src/core/planningCanvas.ts";

const note = (id: string, text: string, rev: number, x = 0): CanvasItem => ({
  id,
  kind: "note",
  x,
  y: 0,
  text,
  rev,
});

const edit = (ops: CanvasEdit["ops"]): CanvasEdit => ({ ops });

// Regression: after a restore moved the planning revision back, a note the user rewrote below the
// request's revision looked unchanged, and the agent's change replaced the user's text.
test("an agent's change skips an item the user rewrote after a restore and applies to the rest", () => {
  const asked = [note("a", "A", 1), note("b", "B", 1, 100)];

  const sent: CanvasRequest = {
    selected: ["a", "b"],
    revision: 8,
    fingerprints: canvasFingerprints(asked, ["a", "b"]),
  };

  const restored: PlanningCanvas = { items: [note("a", "Mine", 3), asked[1]!] };

  const result = Result.getOrThrow(
    applyCanvasEdit({
      canvas: restored,
      request: sent,
      edit: edit([
        { op: "write", id: "a", text: "Agent" },
        { op: "write", id: "b", text: "Agent" },
      ]),
      feedback: "fb",
      stamp: 4,
      at: "t4",
    }),
  );

  expect(result.canvas.items.map((item) => (item.kind === "note" ? item.text : ""))).toEqual([
    "Mine",
    "Agent",
  ]);
  expect(result.applied.skipped).toEqual([
    { id: "a", reason: "changed on the board after the request" },
  ]);
});

// Regression: after a restore, the user's own change stamped with the agent change's revision
// looked untouched, and undo rolled the user's change back.
test("undo keeps an item the user changed after a restore, even at the agent change's revision", () => {
  const applied = Result.getOrThrow(
    applyCanvasEdit({
      canvas: { items: [note("a", "A", 1)] },
      request: { selected: [], revision: 1 },
      edit: edit([{ op: "write", id: "a", text: "Agent" }]),
      feedback: "fb",
      stamp: 5,
      at: "t5",
    }),
  );

  const later: PlanningCanvas = { items: [note("a", "Mine", 5)] };
  const undone = Result.getOrThrow(undoCanvasEdit(later, applied.record, 6, "t6"));

  expect(undone.canvas.items).toEqual(later.items);
  expect(undone.record.undone?.skipped).toEqual([
    { id: "a", reason: "changed after the agent's change" },
  ]);
});

const asked = (item: CanvasItem): CanvasRequest => ({
  selected: [item.id],
  revision: 8,
  fingerprints: canvasFingerprints([item], [item.id]),
});

/** What the agent's one op changed and skipped on `canvas`, for a request sent as `request`. */
const applied = (canvas: PlanningCanvas, request: CanvasRequest, op: CanvasEdit["ops"][number]) =>
  Result.getOrThrow(
    applyCanvasEdit({ canvas, request, edit: edit([op]), feedback: "fb", stamp: 9, at: "t9" }),
  ).applied;

// Regression: a note read back from planning.json with its fields in another order looked changed,
// and the agent's change to it was skipped.
test("an item only rebuilt in another field order still takes the agent's change", () => {
  const sent = asked({ id: "a", kind: "note", x: 0, y: 0, text: "A", rev: 1 });

  const read: PlanningCanvas = {
    items: [{ text: "A", rev: 1, y: 0, kind: "note", x: 0, id: "a" }],
  };

  const result = applied(read, sent, { op: "write", id: "a", text: "Agent" });

  expect(result).toMatchObject({ changed: ["a"], skipped: [] });
});

const free = {
  id: "free",
  kind: "arrow",
  x: 0,
  y: 0,
  start: { x: 0, y: 0 },
  end: { x: 100, y: 0 },
  rev: 1,
} as const;

const pointer = (id: string, to: string) => ({ ...free, id, start: { x: 0, y: 0, bind: { to } } });

test("an arrow redrawn for the note it is bound to still takes the agent's change", () => {
  const target = note("n1", "Target", 1);
  const drawn = pointer("arrow", "n1");

  const redrawn: CanvasItem = {
    ...drawn,
    x: 10,
    y: -5,
    end: { x: 90, y: 5 },
  };

  const result = applied({ items: [target, redrawn] }, asked(drawn), {
    op: "style",
    id: "arrow",
    color: "red",
  });

  expect(result).toMatchObject({ changed: ["arrow"], skipped: [] });
});

test("after a restore, connect skips changed free ends but still edits a layout-shifted arrow", () => {
  const half = pointer("half", "n");
  const shifted = { ...free, id: "shifted" };
  const n = note("n", "Target", 1);

  const changed = [
    { ...free, start: { x: 0, y: 10 }, rev: 3 },
    { ...half, x: 10, y: -5, start: { ...half.start, y: 5 }, end: { x: 90, y: 0 }, rev: 3 },
  ];

  const result = Result.getOrThrow(
    applyCanvasEdit({
      canvas: { items: [n, ...changed, { ...shifted, y: 440 }] },
      request: {
        selected: [],
        revision: 8,
        fingerprints: canvasFingerprints([n, free, half, shifted], []),
      },
      edit: edit([
        { op: "connect", id: "free", start: { x: 0, y: 50 } },
        { op: "connect", id: "half", end: { x: 100, y: 50 } },
        { op: "connect", id: "shifted", end: { x: 100, y: 490 } },
      ]),
      feedback: "fb",
      stamp: 4,
      at: "t4",
    }),
  );

  expect(result.applied.changed).toEqual(["shifted"]);
  expect(result.canvas.items.slice(1, 3)).toEqual(changed);
  expect(result.applied.skipped).toEqual([
    { id: "free", reason: "changed on the board after the request" },
    { id: "half", reason: "changed on the board after the request" },
  ]);
});

test("removing a selected note skips new or changed arrow bindings without partially unbinding", () => {
  const selected = ["a", "b", "c"];
  const notes = selected.map((id) => note(id, id, 1));
  const a = pointer("first", "a");
  const b = pointer("changed", "b");
  const c = pointer("unchanged", "c");
  const arrows = [a, { ...pointer("later", "a"), rev: 3 }, { ...b, text: "Mine", rev: 3 }];

  const result = Result.getOrThrow(
    applyCanvasEdit({
      canvas: { items: [...notes, ...arrows, c] },
      request: {
        selected,
        revision: 8,
        fingerprints: canvasFingerprints([...notes, a, b, c], selected),
      },
      edit: edit(selected.map((id) => ({ op: "remove", id }))),
      feedback: "fb",
      stamp: 4,
      at: "t4",
    }),
  );

  expect(result.applied.removed).toEqual(["c"]);
  expect(result.applied.changed).toEqual(["unchanged"]);
  expect(result.applied.skipped).toEqual([
    { id: "a", reason: "changed on the board after the request" },
    { id: "b", reason: "changed on the board after the request" },
  ]);
  expect(result.canvas.items.slice(0, -1)).toEqual([...notes.slice(0, 2), ...arrows]);
});
