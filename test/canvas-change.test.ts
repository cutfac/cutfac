import { expect, test } from "bun:test";

import type { CanvasChangeRecord } from "../src/core/canvasChange.ts";
import type { Planning } from "../src/core/planning.ts";
import type { CanvasItem, PlanningCanvas } from "../src/core/planningCanvas.ts";
import type { Feedback } from "../src/core/schema.ts";
import {
  advanceSnapshot,
  canvasChangeCounts,
  canvasChangeSeenFor,
  canvasChangeSkipped,
  pillOutdated,
  pillSnapshot,
  skippedCounts,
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

const seenFor = (key: string, initial: readonly CanvasChangeRecord[] = []) => {
  const store: CanvasChangeSeenStore = new Map();

  canvasChangeSeenFor(store, key, initial);

  return (changes: readonly CanvasChangeRecord[]) => canvasChangeSeenFor(store, key, changes);
};

test("records present at mount are old and produce no event", () => {
  const old = record();

  expect(seenFor("mount", [old])([old]).events).toEqual([]);

  const undoneAtMount: CanvasChangeRecord = {
    ...old,
    undone: { revision: 3, at: "2026-01-01T00:00:05.000Z", skipped: [] },
  };

  expect(seenFor("undone-at-mount", [undoneAtMount])([undoneAtMount]).events).toEqual([]);
});

test("a new record highlights added and changed ids, not removed ones", () => {
  const old = record({ feedback: "f0", revision: 1 });
  const added = record({ feedback: "f1", revision: 2 });
  const { events } = seenFor("new", [old])([old, added]);

  expect(events).toHaveLength(1);
  expect(events[0]?.kind).toBe("apply");
  expect(events[0]?.ids).toEqual(["added", "changed"]);
  expect(events[0]?.record.feedback).toBe("f1");
});

test("a record whose undone appears later counts as an undo event with restored ids", () => {
  const applied = record();
  const emit = seenFor("undo-later", [applied]);

  expect(emit([applied]).events).toEqual([]);

  const undone: CanvasChangeRecord = {
    ...applied,
    undone: {
      revision: 3,
      at: "2026-01-01T00:00:05.000Z",
      skipped: [{ id: "changed", reason: "changed after the agent's change" }],
    },
  };

  const { events } = emit([undone]);

  expect(events).toHaveLength(1);
  expect(events[0]?.kind).toBe("undo");
  expect(events[0]?.ids).toEqual(["removed"]);
  expect(emit([undone]).events).toEqual([]);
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

  const { events: applyEvents } = seenFor("skipped-apply", [])([applied]);

  expect(applyEvents[0]?.counts.skipped).toBe(2);

  const undone: CanvasChangeRecord = {
    ...applied,
    undone: {
      revision: 3,
      at: "2026-01-01T00:00:05.000Z",
      skipped: [{ id: "changed", reason: "changed after the agent's change" }],
    },
  };

  const { events: undoEvents } = seenFor("skipped-undo", [applied])([undone]);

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

  const { events } = seenFor("undo-all", [applied])([undone]);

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

  const { events } = seenFor("undone-first", [])([undone]);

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

const request = (id: string, at: string): Feedback => ({
  id,
  at,
  body: id,
  author: "you",
  status: "open",
});

const note = (id: string, rev?: number): CanvasItem => ({
  id,
  kind: "note",
  x: 0,
  y: 0,
  text: id,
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

const canvasWith = (...items: readonly CanvasItem[]): PlanningCanvas => ({ items });

const draftShot = {
  id: "s1",
  sketch: "open",
  visual: "Platform",
  line: "Go",
  purpose: "Opening",
  seconds: 2,
};

const draftPlan = { title: "Plan", why: "Waiting", shots: [draftShot] };

const bookWith = (overrides: Partial<Planning> = {}): Planning => ({
  version: 1,
  created: "2026-01-01T00:00:00.000Z",
  versions: [],
  drafts: [],
  ...overrides,
});

const version = (id: string, feedbackId: string): Planning["versions"][number] => ({
  id,
  feedbackId,
  index: 0,
  at: "2026-01-01T00:00:00.000Z",
  value: { kind: "board", plan: draftPlan },
});

const pillContext = (book: Planning, snapshot = pillSnapshot(book), userEdited = false) => ({
  book,
  snapshot,
  userEdited,
  versions: book.versions,
});

test("the apply pill goes stale when a later request is sent after the change", () => {
  const applied = record({ feedback: "f1", revision: 2, at: "2026-01-01T00:00:10.000Z" });
  const canvas = canvasWith(note("a", 2));
  const earlier = request("f0", "2026-01-01T00:00:00.000Z");
  const current = request("f1", "2026-01-01T00:00:05.000Z");
  const later = request("f2", "2026-01-01T00:00:11.000Z");
  const context = pillContext(bookWith());

  expect(pillOutdated(applied, [earlier, current], canvas, context)).toBe(false);
  expect(pillOutdated(applied, [earlier, current, later], canvas, context)).toBe(true);
});

test("a request queued before the change does not stale the pill", () => {
  const applied = record({ feedback: "f1", revision: 2, at: "2026-01-01T00:00:10.000Z" });
  const canvas = canvasWith(note("a", 2));
  const current = request("f1", "2026-01-01T00:00:05.000Z");
  const queued = request("f2", "2026-01-01T00:00:08.000Z");

  expect(pillOutdated(applied, [current, queued], canvas, pillContext(bookWith()))).toBe(false);
});

test("the apply pill goes stale when the canvas has an unrelated edit", () => {
  const applied = record({ feedback: "f1", revision: 5 });
  const feedback = [request("f1", "2026-01-01T00:00:00.000Z")];
  const context = pillContext(bookWith());

  expect(pillOutdated(applied, feedback, canvasWith(note("a", 5)), context)).toBe(false);
  expect(pillOutdated(applied, feedback, canvasWith(note("a", 6)), context)).toBe(true);
});

test("planning follow-up rows and shifts for the same request do not stale the pill", () => {
  const applied = record({ feedback: "f1", revision: 5, at: "2026-01-01T00:00:10.000Z" });
  const feedback = [request("f1", "2026-01-01T00:00:05.000Z")];
  const before = bookWith({ current: "v1", versions: [version("v1", "f1")] });

  const after = bookWith({
    current: "v1",
    versions: [version("v1", "f1"), version("v2", "f1")],
  });

  const canvas = canvasWith(note("a", 6), row("row-v2", "v2", 6));

  expect(pillOutdated(applied, feedback, canvas, pillContext(after, pillSnapshot(before)))).toBe(
    false,
  );
});

test("a version added for another request closes the pill", () => {
  const applied = record({ feedback: "f1", revision: 5, at: "2026-01-01T00:00:10.000Z" });
  const feedback = [request("f1", "2026-01-01T00:00:05.000Z")];
  const before = bookWith({ current: "v1", versions: [version("v1", "f1")] });

  const after = bookWith({
    current: "v1",
    versions: [version("v1", "f1"), version("v2", "f2")],
  });

  const canvas = canvasWith(note("a", 5));

  expect(pillOutdated(applied, feedback, canvas, pillContext(after, pillSnapshot(before)))).toBe(
    true,
  );
});

test("switching the working version closes the pill", () => {
  const applied = record({ feedback: "f1", revision: 5, at: "2026-01-01T00:00:10.000Z" });
  const feedback = [request("f1", "2026-01-01T00:00:05.000Z")];
  const versions = [version("v1", "f1"), version("v2", "f1")];
  const before = bookWith({ current: "v1", versions });
  const after = bookWith({ current: "v2", versions });
  const canvas = canvasWith(note("a", 5));

  expect(pillOutdated(applied, feedback, canvas, pillContext(after, pillSnapshot(before)))).toBe(
    true,
  );
});

test("the same request's version advance keeps the pill, and a later user switch closes it", () => {
  const applied = record({ feedback: "f1", revision: 5, at: "2026-01-01T00:00:10.000Z" });
  const feedback = [request("f1", "2026-01-01T00:00:05.000Z")];
  const canvas = canvasWith(note("a", 5));
  const intermediate = bookWith({ current: "v1", versions: [version("v1", "f0")] });
  const snapshot = pillSnapshot(intermediate);

  const advanced = bookWith({
    current: "v2",
    versions: [version("v1", "f0"), version("v2", "f1"), version("v3", "f1")],
  });

  expect(pillOutdated(applied, feedback, canvas, pillContext(intermediate, snapshot))).toBe(false);
  expect(pillOutdated(applied, feedback, canvas, pillContext(advanced, snapshot))).toBe(false);

  const folded = advanceSnapshot(snapshot, applied, advanced);

  expect(folded).toEqual({ current: "v2", drafts: [], versions: ["v1", "v2", "v3"] });

  const switched = bookWith({ ...advanced, current: "v3" });

  expect(pillOutdated(applied, feedback, canvas, pillContext(switched, folded))).toBe(true);
});

test("a storyboard draft edit after the agent change closes the pill", () => {
  const applied = record({ feedback: "f1", revision: 5, at: "2026-01-01T00:00:10.000Z" });
  const feedback = [request("f1", "2026-01-01T00:00:05.000Z")];
  const canvas = canvasWith(note("a", 5));
  const before = bookWith({ current: "v1", versions: [version("v1", "f1")] });
  const snapshot = pillSnapshot(before);

  const edited = bookWith({
    current: "v1",
    versions: [version("v1", "f1")],
    drafts: [
      {
        base: "v1",
        token: "draft-1",
        value: {
          kind: "board",
          plan: { ...draftPlan, shots: [{ ...draftShot, line: "Edited" }] },
        },
      },
    ],
  });

  expect(pillOutdated(applied, feedback, canvas, pillContext(before, snapshot))).toBe(false);
  expect(pillOutdated(applied, feedback, canvas, pillContext(edited, snapshot))).toBe(true);
});

test("a draft value edit counts even when its base and token stay the same", () => {
  const applied = record({ feedback: "f1", revision: 5, at: "2026-01-01T00:00:10.000Z" });
  const feedback = [request("f1", "2026-01-01T00:00:05.000Z")];
  const canvas = canvasWith(note("a", 5));

  const before = bookWith({
    drafts: [{ base: "v1", token: "t1", value: { kind: "board", plan: draftPlan } }],
  });

  const snapshot = pillSnapshot(before);

  const after = bookWith({
    drafts: [
      {
        base: "v1",
        token: "t1",
        value: { kind: "board", plan: { ...draftPlan, title: "Renamed" } },
      },
    ],
  });

  expect(pillOutdated(applied, feedback, canvas, pillContext(before, snapshot))).toBe(false);
  expect(pillOutdated(applied, feedback, canvas, pillContext(after, snapshot))).toBe(true);
});

test("a user canvas op after the change stales the pill", () => {
  const applied = record({ feedback: "f1", revision: 5, at: "2026-01-01T00:00:10.000Z" });
  const feedback = [request("f1", "2026-01-01T00:00:05.000Z")];
  const canvas = canvasWith(note("a", 5));

  expect(pillOutdated(applied, feedback, canvas, pillContext(bookWith(), undefined, true))).toBe(
    true,
  );
});

test("items restored by the undo do not count as unrelated edits", () => {
  const applied = record({ feedback: "f1", revision: 5 });

  const undone: CanvasChangeRecord = {
    ...applied,
    undone: { revision: 6, at: "2026-01-01T00:00:05.000Z", skipped: [] },
  };

  const feedback = [request("f1", "2026-01-01T00:00:00.000Z")];
  const context = pillContext(bookWith());

  expect(pillOutdated(undone, feedback, canvasWith(note("a", 6)), context)).toBe(false);
  expect(pillOutdated(undone, feedback, canvasWith(note("a", 7)), context)).toBe(true);
});

test("skipped counts separate stale items from repeated notes and figures", () => {
  expect(
    skippedCounts({
      skipped: [
        { id: "a", reason: "changed on the board after the request" },
        { id: "b", reason: "a note with this text is already on the canvas" },
        { id: "c", reason: "a note with this text is already on the canvas" },
        { id: "d", reason: "already on the canvas" },
      ],
    }),
  ).toEqual({ stale: 1, repeated: 3 });
});
