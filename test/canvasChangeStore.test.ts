import { expect } from "bun:test";

import { Effect } from "effect";

import { MAX_CANVAS_CHANGES, type CanvasEdit } from "../src/core/canvasChange.ts";
import { applyAgentCanvas, prepareCanvasRequest } from "../src/core/canvasEdit.ts";
import { canvasSelection } from "../src/core/canvasLayout.ts";
import { requestEdit, resolveEdit, resolveEditWithCanvas } from "../src/core/edits.ts";
import { InvalidRequest } from "../src/core/errors.ts";
import { createItem } from "../src/core/items.ts";
import type { PlanningCanvas } from "../src/core/planningCanvas.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("canvas change"));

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

const stripRev = (canvas: PlanningCanvas | undefined) =>
  canvas?.items.map((item) => {
    const { rev: _, ...rest } = item;

    return rest;
  });

const openBoard = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Return" });
  const { feedback } = yield* requestEdit(item.id, { body: "Plan", creative: { kind: "board" } });

  const resolved = yield* resolveEdit(item.id, feedback.id, "Ready", undefined, {
    concepts: [concept],
  });

  const book = yield* readPlanning(resolved);
  const version = book.versions[0]!;

  if (version.value.kind !== "board") throw new Error("Missing storyboard");

  return { item, base: version.id, plan: version.value.plan };
});

it.effect(
  "prepareCanvasRequest records the current revision and refuses gone items without writing",
  () =>
    Effect.gen(function* () {
      const { item } = yield* openBoard();
      const ws = yield* Workspace;
      const file = item.dir + "/planning.json";

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "add", item: note("n1") }],
      });
      const before = yield* ws.readText(file);

      const request = yield* prepareCanvasRequest(item.id, { selected: ["n1"] });

      expect(request).toEqual({
        selected: ["n1"],
        revision: 2,
        fingerprints: { n1: expect.any(String) },
      });
      expect(yield* ws.readText(file)).toBe(before);

      const failure = yield* Effect.flip(
        prepareCanvasRequest(item.id, { selected: ["n1", "gone"] }),
      );

      expect(failure._tag).toBe("InvalidRequest");
      expect(failure.message).toBe("Some selected canvas items are gone. Select them again.");
      expect(yield* ws.readText(file)).toBe(before);
    }),
);

it.effect("a refused agent canvas edit leaves planning.json untouched", () =>
  Effect.gen(function* () {
    const { item } = yield* openBoard();
    const ws = yield* Workspace;
    const file = item.dir + "/planning.json";

    yield* changePlanning(item.id, {
      kind: "canvas",
      ops: [{ op: "add", item: note("n1") }],
    });

    const { feedback } = yield* requestEdit(item.id, {
      body: "Move the note",
      canvas: { selected: ["n1"] },
    });

    const before = yield* ws.readText(file);

    const unknown = yield* Effect.flip(
      applyAgentCanvas(item.id, feedback.id, feedback.canvas!, {
        ops: [{ op: "move", id: "ghost", x: 1, y: 1 }],
      }),
    );

    expect(unknown._tag).toBe("InvalidRequest");
    expect(unknown.message).toContain("ghost");
    expect(yield* ws.readText(file)).toBe(before);
  }),
);

it.effect(
  "a board move stamps rev so a request made before it skips that item and reports the change",
  () =>
    Effect.gen(function* () {
      const { item } = yield* openBoard();

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [
          { op: "add", item: note("n1", "A", 0, 0) },
          { op: "add", item: note("n2", "B", 10, 10) },
        ],
      });

      const { feedback } = yield* requestEdit(item.id, {
        body: "Tidy the notes",
        canvas: { selected: ["n1", "n2"] },
      });

      const request = feedback.canvas!;

      expect(request.revision).toBe(2);

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "move", id: "n1", x: 50, y: 60 }],
      });

      const moved = yield* readPlanning(item);

      expect(moved.revision).toBe(3);
      expect(moved.canvas?.items.find((entry) => entry.id === "n1")).toMatchObject({
        x: 50,
        y: 60,
        rev: 3,
      });
      expect(canvasSelection(moved, request).changedSinceRequest).toEqual(["n1"]);

      const applied = yield* applyAgentCanvas(item.id, feedback.id, request, {
        ops: [
          { op: "move", id: "n1", x: 999, y: 999 },
          { op: "write", id: "n2", text: "B edited" },
          { op: "add", note: { x: 0, y: 200, text: "new note" } },
        ],
      });

      expect(applied).toEqual({
        changed: ["n2"],
        added: [`${feedback.id}-note-1`],
        removed: [],
        skipped: [{ id: "n1", reason: "changed on the board after the request" }],
        replay: false,
      });

      const after = yield* readPlanning(item);

      expect(after.canvas?.items.find((entry) => entry.id === "n1")).toMatchObject({
        x: 50,
        y: 60,
        rev: 3,
      });
      expect(after.canvas?.items.find((entry) => entry.id === "n2")).toMatchObject({
        text: "B edited",
        rev: 4,
      });
    }),
);

it.effect(
  "an agent canvas edit whose ops are all skipped still writes a record and bumps the revision",
  () =>
    Effect.gen(function* () {
      const { item } = yield* openBoard();

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "add", item: note("n1", "A", 0, 0) }],
      });

      const { feedback } = yield* requestEdit(item.id, {
        body: "Move the note",
        canvas: { selected: ["n1"] },
      });

      const request = feedback.canvas!;

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "move", id: "n1", x: 50, y: 60 }],
      });

      const applied = yield* applyAgentCanvas(item.id, feedback.id, request, {
        ops: [{ op: "move", id: "n1", x: 999, y: 999 }],
      });

      expect(applied).toEqual({
        changed: [],
        added: [],
        removed: [],
        skipped: [{ id: "n1", reason: "changed on the board after the request" }],
        replay: false,
      });

      const after = yield* readPlanning(item);

      expect(after.revision).toBe(4);
      expect(after.canvasChanges).toHaveLength(1);
      expect(after.canvasChanges?.[0]).toMatchObject({
        feedback: feedback.id,
        revision: 4,
        entries: [],
        skipped: [{ id: "n1", reason: "changed on the board after the request" }],
      });
      expect(after.canvas?.items.find((entry) => entry.id === "n1")).toMatchObject({
        x: 50,
        y: 60,
        rev: 3,
      });
    }),
);

it.effect("undo skips a row the user switches to another version after the agent moved it", () =>
  Effect.gen(function* () {
    const { item, base, plan } = yield* openBoard();

    const { feedback } = yield* requestEdit(item.id, {
      body: "Move the row",
      canvas: { selected: ["main"] },
    });

    const applied = yield* applyAgentCanvas(item.id, feedback.id, feedback.canvas!, {
      ops: [{ op: "move", id: "main", x: 50, y: 80 }],
    });

    expect(applied.changed).toEqual(["main"]);

    const forked = yield* changePlanning(item.id, {
      kind: "fork",
      base,
      value: { kind: "board", plan },
    });

    const copy = forked.versions.at(-1)!;

    const shown = yield* changePlanning(item.id, {
      kind: "canvas",
      ops: [{ op: "show", id: "main", version: copy.id, expected: base }],
    });

    expect(shown.canvas?.items.find((entry) => entry.id === "main")).toMatchObject({
      version: copy.id,
      rev: 4,
    });

    const undone = yield* changePlanning(item.id, {
      kind: "canvas-undo",
      feedback: feedback.id,
    });

    expect(undone.canvas?.items.find((entry) => entry.id === "main")).toMatchObject({
      version: copy.id,
      x: 50,
      y: 80,
      rev: 4,
    });
    expect(undone.canvasChanges?.[0]?.undone?.skipped).toEqual([
      { id: "main", reason: "changed after the agent's change" },
    ]);
  }),
);

it.effect("replaying the same canvas edit writes nothing, while different ops are refused", () =>
  Effect.gen(function* () {
    const { item } = yield* openBoard();
    const ws = yield* Workspace;
    const file = item.dir + "/planning.json";

    yield* changePlanning(item.id, {
      kind: "canvas",
      ops: [{ op: "add", item: note("n1", "A", 0, 0) }],
    });

    const { feedback } = yield* requestEdit(item.id, {
      body: "Tidy the note",
      canvas: { selected: ["n1"] },
    });

    const request = feedback.canvas!;

    const ops: CanvasEdit["ops"] = [
      { op: "move", id: "n1", x: 20, y: 30 },
      { op: "add", note: { x: 0, y: 100, text: "new note" } },
      {
        op: "add",
        figure: { id: "look", kind: "arrow", start: { x: -50, y: 80 }, end: { to: "n1" } },
      },
    ];

    const first = yield* applyAgentCanvas(item.id, feedback.id, request, { ops });

    expect(first).toEqual({
      changed: ["n1"],
      added: [`${feedback.id}-note-1`, "look"],
      removed: [],
      skipped: [],
      replay: false,
    });

    const saved = yield* ws.readText(file);

    const second = yield* applyAgentCanvas(item.id, feedback.id, request, { ops });

    expect(second).toEqual({ ...first, replay: true });
    expect(yield* ws.readText(file)).toBe(saved);

    const failure = yield* Effect.flip(
      applyAgentCanvas(item.id, feedback.id, request, {
        ops: [{ op: "move", id: "n1", x: 60, y: 70 }],
      }),
    );

    expect(failure._tag).toBe("InvalidRequest");
    expect(failure.message).toBe(
      "This request's canvas change is already applied. Ask for more in a new request.",
    );
    expect(yield* ws.readText(file)).toBe(saved);
  }),
);

it.effect(
  "canvas-undo restores the prior canvas exactly, marks the record undone and is a no-op twice",
  () =>
    Effect.gen(function* () {
      const { item } = yield* openBoard();

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [
          { op: "add", item: note("n1", "A", 0, 0) },
          { op: "add", item: note("n2", "B", 10, 10) },
          {
            op: "add",
            item: { id: "ref", kind: "reference", x: 0, y: 100, path: "references/logo.png" },
          },
        ],
      });

      const beforeBook = yield* readPlanning(item);

      const { feedback } = yield* requestEdit(item.id, {
        body: "Clean up the notes",
        canvas: { selected: ["n1", "n2", "ref"] },
      });

      const applied = yield* applyAgentCanvas(item.id, feedback.id, feedback.canvas!, {
        ops: [
          { op: "remove", id: "n1" },
          { op: "move", id: "n2", x: 90, y: 80 },
          { op: "add", note: { x: 20, y: 30, text: "agent note" } },
        ],
      });

      expect(applied.removed).toEqual(["n1"]);
      expect(applied.changed).toEqual(["n2"]);
      expect(applied.added).toEqual([`${feedback.id}-note-1`]);

      const changedBook = yield* readPlanning(item);
      expect(changedBook.canvasChanges).toHaveLength(1);

      const undone = yield* changePlanning(item.id, {
        kind: "canvas-undo",
        feedback: feedback.id,
      });

      expect(stripRev(undone.canvas)).toEqual(stripRev(beforeBook.canvas));
      expect(undone.canvasChanges?.[0]?.undone).toMatchObject({ revision: undone.revision });

      const revisionAfter = undone.revision;

      const second = yield* changePlanning(item.id, {
        kind: "canvas-undo",
        feedback: feedback.id,
      });

      expect(second.revision).toBe(revisionAfter);
      expect(second.canvas).toEqual(undone.canvas);

      const none = yield* Effect.flip(
        changePlanning(item.id, { kind: "canvas-undo", feedback: "missing" }),
      );

      expect(none._tag).toBe("InvalidRequest");
      expect(none.message).toBe("Nothing to undo for that request.");
    }),
);

it.effect("a re-sent canvas resolve after its record was trimmed does not apply twice", () =>
  Effect.gen(function* () {
    const { item } = yield* openBoard();
    const ws = yield* Workspace;
    const file = item.dir + "/planning.json";

    const { feedback } = yield* requestEdit(item.id, {
      body: "Tidy the board",
      canvas: { selected: [] },
    });

    const edit: CanvasEdit = {
      ops: [{ op: "add", note: { x: 10, y: 20, text: "agent note" } }],
    };

    yield* resolveEditWithCanvas(item.id, feedback.id, "Added a note", undefined, undefined, edit);

    for (let i = 0; i < MAX_CANVAS_CHANGES; i += 1) {
      const other = yield* requestEdit(item.id, {
        body: `Tidy again ${i}`,
        canvas: { selected: [] },
      });

      yield* applyAgentCanvas(item.id, other.feedback.id, other.feedback.canvas!, {
        ops: [{ op: "add", note: { x: 0, y: 0, text: `other ${i}` } }],
      });
    }

    const before = yield* readPlanning(item);
    const text = yield* ws.readText(file);
    expect(before.canvasChanges?.some((record) => record.feedback === feedback.id)).toBe(false);

    const failure = yield* Effect.flip(
      resolveEditWithCanvas(item.id, feedback.id, "Added a note", undefined, undefined, edit),
    );

    expect(failure).toBeInstanceOf(InvalidRequest);
    expect(failure.message).toBe(
      "This request is already resolved. Ask for more in a new request.",
    );
    expect(yield* ws.readText(file)).toBe(text);
    expect(yield* readPlanning(item)).toEqual(before);
  }),
);
