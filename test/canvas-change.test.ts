import { expect, test } from "bun:test";

import type { CanvasChangeRecord } from "../src/core/canvasChange.ts";
import {
  canvasChangeCounts,
  canvasChangeEvents,
  canvasChangeSeen,
  canvasChangeSeenFor,
  canvasChangeSkipped,
  canvasUndoIds,
  type CanvasChangeSeenStore,
} from "../web/src/lib/canvas-change.ts";

const record = (overrides: Partial<CanvasChangeRecord> = {}): CanvasChangeRecord => ({
  feedback: "f1",
  revision: 2,
  at: "2026-01-01T00:00:00.000Z",
  ops: [],
  entries: [
    { id: "added", change: "added", index: 0 },
    { id: "changed", change: "changed", index: 1 },
    { id: "removed", change: "removed", index: 2 },
  ],
  skipped: [],
  ...overrides,
});

test("records present at mount are old and produce no event", () => {
  const old = record();
  const seen = canvasChangeSeen([old]);

  expect(canvasChangeEvents(seen, [old]).events).toEqual([]);

  const undoneAtMount: CanvasChangeRecord = {
    ...old,
    undone: { revision: 3, at: "2026-01-01T00:00:05.000Z", skipped: [] },
  };

  expect(canvasChangeEvents(canvasChangeSeen([undoneAtMount]), [undoneAtMount]).events).toEqual([]);
});

test("a new record highlights added and changed ids, not removed ones", () => {
  const old = record({ feedback: "f0", revision: 1 });
  const added = record({ feedback: "f1", revision: 2 });
  const seen = canvasChangeSeen([old]);

  const { events } = canvasChangeEvents(seen, [old, added]);

  expect(events).toHaveLength(1);
  expect(events[0]?.kind).toBe("apply");
  expect(events[0]?.ids).toEqual(["added", "changed"]);
  expect(events[0]?.record.feedback).toBe("f1");
});

test("a record whose undone appears later counts as an undo event with restored ids", () => {
  const applied = record();
  const seen = canvasChangeSeen([applied]);

  expect(canvasChangeEvents(seen, [applied]).events).toEqual([]);

  const undone: CanvasChangeRecord = {
    ...applied,
    undone: {
      revision: 3,
      at: "2026-01-01T00:00:05.000Z",
      skipped: [{ id: "changed", reason: "changed after the agent's change" }],
    },
  };

  const { seen: after, events } = canvasChangeEvents(seen, [undone]);

  expect(events).toHaveLength(1);
  expect(events[0]?.kind).toBe("undo");
  expect(events[0]?.ids).toEqual(["removed"]);
  expect(canvasUndoIds(undone)).toEqual(["removed"]);
  expect(canvasChangeEvents(after, [undone]).events).toEqual([]);
});

test("skipped counts cover the change and its undo", () => {
  const applied = record({
    skipped: [
      { id: "a", reason: "changed on the board after the request" },
      { id: "b", reason: "changed on the board after the request" },
    ],
  });

  expect(canvasChangeCounts(applied)).toEqual({
    added: 1,
    changed: 1,
    removed: 1,
    skipped: 2,
  });
  expect(canvasChangeSkipped(applied)).toBe(2);

  const seen = canvasChangeSeen([]);
  const { events: applyEvents } = canvasChangeEvents(seen, [applied]);

  expect(applyEvents[0]?.counts.skipped).toBe(2);

  const undone: CanvasChangeRecord = {
    ...applied,
    undone: {
      revision: 3,
      at: "2026-01-01T00:00:05.000Z",
      skipped: [{ id: "changed", reason: "changed after the agent's change" }],
    },
  };

  const beforeUndo = canvasChangeSeen([applied]);
  const { events: undoEvents } = canvasChangeEvents(beforeUndo, [undone]);

  expect(undoEvents[0]?.kind).toBe("undo");
  expect(undoEvents[0]?.counts.skipped).toBe(1);
  expect(canvasChangeSkipped(undone)).toBe(3);
});

test("an undo with no skips restores both changed and removed entries", () => {
  const applied = record();

  const undone: CanvasChangeRecord = {
    ...applied,
    undone: { revision: 3, at: "2026-01-01T00:00:05.000Z", skipped: [] },
  };

  const { events } = canvasChangeEvents(canvasChangeSeen([applied]), [undone]);

  expect(events).toHaveLength(1);
  expect(events[0]?.kind).toBe("undo");
  expect(events[0]?.ids).toEqual(["changed", "removed"]);
  expect(events[0]?.counts.skipped).toBe(0);
});

test("a record first seen already undone counts as an undo event", () => {
  const undone: CanvasChangeRecord = {
    ...record(),
    undone: {
      revision: 3,
      at: "2026-01-01T00:00:05.000Z",
      skipped: [{ id: "changed", reason: "changed after the agent's change" }],
    },
  };

  const { events } = canvasChangeEvents(canvasChangeSeen([]), [undone]);

  expect(events).toHaveLength(1);
  expect(events[0]?.kind).toBe("undo");
  expect(events[0]?.ids).toEqual(["removed"]);
  expect(events[0]?.counts.skipped).toBe(1);
});

test("seen state outlives a remount and a fresh window seeds nothing", () => {
  const store: CanvasChangeSeenStore = new Map();
  const key = "item-1:created-1";
  const old = record({ feedback: "f0", revision: 1 });

  expect(canvasChangeSeenFor(store, key, [old]).events).toEqual([]);

  const added = record({ feedback: "f1", revision: 2 });
  const { events } = canvasChangeSeenFor(store, key, [old, added]);

  expect(events).toHaveLength(1);
  expect(events[0]?.kind).toBe("apply");
  expect(events[0]?.ids).toEqual(["added", "changed"]);
  expect(canvasChangeSeenFor(new Map(), key, [old, added]).events).toEqual([]);
});
