import { expect } from "bun:test";

import { Effect } from "effect";

import { canvasLayout, rowSize } from "../src/core/canvasLayout.ts";
import { DUPLICATE_GAP } from "../src/core/canvasPlace.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { createItem, getItem, mutateItem } from "../src/core/items.ts";
import { MAIN_ROW, ROW_STEP, rowsOf } from "../src/core/planningCanvas.ts";
import { changePlanning, planningDetail, readPlanning } from "../src/core/planningStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("canvas rows"));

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

const fill = (count: number) => Array.from({ length: count }, (_, i) => note(`note-${i}`, "", i));

const openBoard = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Return" });
  const { feedback } = yield* requestEdit(item.id, { body: "Plan", creative: { kind: "board" } });

  const resolved = yield* resolveEdit(item.id, feedback.id, "Ready", undefined, {
    concepts: [concept],
  });

  const book = yield* readPlanning(resolved);
  const version = book.versions[0]!;

  if (version.value.kind !== "board") throw new Error("Missing storyboard");

  return { item, parent: feedback.id, base: version.id, plan: version.value.plan };
});

for (const action of ["revision", "checkpoint", "show", "remove"] as const) {
  it.effect(`a row ${action} freezes a lost cut's arrow at its moved outline`, () =>
    Effect.gen(function* () {
      const { item, parent, base, plan } = yield* openBoard();
      const to = { row: MAIN_ROW, cut: plan.shots[1]!.id! };
      const short = { ...plan, shots: plan.shots.slice(0, 1) };
      const value = { kind: "board", plan: short } as const;

      const pointer = {
        id: "pointer",
        kind: "arrow",
        x: 0,
        y: 220,
        start: { x: 0, y: 0 },
        end: { x: 312.5, y: 0, bind: { to } },
      } as const;

      yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: pointer }] });

      const moved = yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "move", id: MAIN_ROW, x: 300, y: 0 }],
      });

      if (action === "revision") {
        const { feedback } = yield* requestEdit(item.id, {
          body: "Keep only the opening",
          creative: { kind: "board", parent, base, plan },
        });

        yield* resolveEdit(item.id, feedback.id, "Shortened", undefined, { concepts: [short] });
      } else if (action === "checkpoint") {
        const draft = { kind: "draft", base, expected: null, value } as const;
        const saved = yield* changePlanning(item.id, draft);

        yield* changePlanning(item.id, {
          kind: "checkpoint",
          base,
          expected: saved.drafts[0]!.token,
        });
      } else if (action === "show") {
        const fork = yield* changePlanning(item.id, { kind: "fork", base, value });

        yield* changePlanning(item.id, {
          kind: "canvas",
          ops: [{ op: "show", id: MAIN_ROW, expected: base, version: fork.versions.at(-1)!.id }],
        });
      } else {
        yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "remove", id: MAIN_ROW }] });
      }

      const saved = yield* readPlanning(item);
      const visible = canvasLayout(saved).items.find((entry) => entry.kind === "arrow");

      expect(visible?.kind === "arrow" && visible.end).toEqual({ x: 612.5, y: 220 });
      expect(saved.canvas?.items.find((entry) => entry.kind === "arrow")?.end).toEqual({
        x: 612.5,
        y: 0,
      });
      expect(moved.canvas?.items.find((entry) => entry.kind === "arrow")?.end).toEqual({
        x: 612.5,
        y: 0,
        bind: { to },
      });
    }),
  );
}

it.effect(
  "a multi-concept storyboard based on a board adds two rows below and leaves the base row alone",
  () =>
    Effect.gen(function* () {
      const { item, parent, base, plan } = yield* openBoard();
      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "add", item: note("canvas") }],
      });

      const { feedback } = yield* requestEdit(item.id, {
        body: "Plan again",
        creative: { kind: "board", parent, base, plan },
      });

      const second = { ...concept, title: "Second", why: "Another angle" };

      const resolved = yield* resolveEdit(item.id, feedback.id, "Two", undefined, {
        concepts: [concept, second],
      });

      const book = yield* readPlanning(resolved);
      const added = book.versions.filter((version) => version.feedbackId === feedback.id);

      expect(added).toHaveLength(2);
      const rows = rowsOf(book.canvas!);
      expect(rows.find((entry) => entry.id === MAIN_ROW)?.version).toBe(base);
      expect(rows.map((entry) => entry.version)).toEqual([
        base,
        ...added.map((version) => version.id),
      ]);
    }),
);

it.effect(
  "storyboard alternatives keep the source row and stack each option below it, moving items in the way",
  () =>
    Effect.gen(function* () {
      const { item, parent, base, plan } = yield* openBoard();
      const size = rowSize(plan.shots.length);
      const step = size.height + DUPLICATE_GAP;

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [
          { op: "add", item: note("in-way", "in-way", 0, step) },
          { op: "add", item: note("beside", "beside", size.width + 100, step) },
        ],
      });

      const { feedback } = yield* requestEdit(item.id, {
        body: "Two options",
        storyboard: { parent, base, plan, selected: [1] },
      });

      const first = plan.shots[0]!;
      const second = plan.shots[1]!;
      const firstId = first.id!;
      const changes = (line: string) => [{ ...frame, number: 1, id: firstId, line }] as const;

      const resolved = yield* resolveEdit(item.id, feedback.id, "Two options", undefined, {
        alternatives: [{ changes: changes("Option A") }, { changes: changes("Option B") }],
      });

      const book = yield* readPlanning(resolved);
      const added = book.versions.filter((version) => version.feedbackId === feedback.id);

      expect(added).toHaveLength(2);
      expect(
        added.map((version) =>
          version.value.kind === "board"
            ? version.value.plan.shots.map((shot) => [shot.id, shot.line])
            : undefined,
        ),
      ).toEqual([
        [
          [firstId, "Option A"],
          [second.id, second.line],
        ],
        [
          [firstId, "Option B"],
          [second.id, second.line],
        ],
      ]);

      const rows = rowsOf(book.canvas!);

      expect(rows.find((row) => row.id === MAIN_ROW)?.version).toBe(base);
      expect(
        rows.filter((row) => row.version !== base).map((row) => [row.x, row.y, row.version]),
      ).toEqual([
        [0, step, added[0]!.id],
        [0, step * 2, added[1]!.id],
      ]);

      const items = book.canvas!.items;

      expect(items.find((entry) => entry.id === "in-way")?.y).toBe(step + step * 2);
      expect(items.find((entry) => entry.id === "beside")?.y).toBe(step);
    }),
);

it.effect("production accepts a canvas row that exists and refuses one that was removed", () =>
  Effect.gen(function* () {
    const { item, parent, base, plan } = yield* openBoard();
    yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note("canvas") }] });
    yield* requestEdit(item.id, {
      body: "Produce",
      creative: { kind: "produce", parent, base, plan, row: MAIN_ROW },
    });
    expect((yield* getItem(item.id)).doc.feedback).toHaveLength(2);

    yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "remove", id: MAIN_ROW }] });

    for (const baseCase of [base, undefined]) {
      const before = yield* getItem(item.id);

      const failure = yield* Effect.flip(
        requestEdit(item.id, {
          body: "Produce again",
          creative: {
            kind: "produce",
            parent,
            plan,
            row: MAIN_ROW,
            ...(baseCase !== undefined && { base: baseCase }),
          },
        }),
      );

      expect(failure._tag).toBe("InvalidRequest");
      expect(failure.message).toContain("storyboard row was removed");
      expect((yield* getItem(item.id)).doc.feedback).toHaveLength(before.doc.feedback.length);
    }
  }),
);

it.effect("forking an ideas version into a row is refused and leaves the plan untouched", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Ideas" });

    const { feedback } = yield* requestEdit(item.id, {
      body: "Suggest",
      creative: { kind: "ideas" },
    });

    const ready = yield* resolveEdit(item.id, feedback.id, "Ideas", undefined, {
      ideas: [{ title: "Spring", premise: "New growth", hook: "Bud", why: "Bright", seconds: 4 }],
    });

    const book = yield* readPlanning(ready);
    const ws = yield* Workspace;
    const file = item.dir + "/planning.json";
    const before = yield* ws.readText(file);

    const failure = yield* Effect.flip(
      changePlanning(item.id, {
        kind: "fork",
        base: book.current!,
        value: book.versions[0]!.value,
        row: { id: "row-ideas", x: 0, y: 0 },
      }),
    );

    expect(failure._tag).toBe("InvalidRequest");
    expect(yield* ws.readText(file)).toBe(before);
  }),
);

it.effect(
  "forking with a row conflicts on main or note id collisions instead of treating them as replays",
  () =>
    Effect.gen(function* () {
      const { item, base, plan } = yield* openBoard();
      const ws = yield* Workspace;
      const file = item.dir + "/planning.json";
      const initial = yield* ws.readText(file);

      const main = yield* Effect.flip(
        changePlanning(item.id, {
          kind: "fork",
          base,
          value: { kind: "board", plan },
          row: { id: MAIN_ROW, x: 0, y: 0 },
        }),
      );

      expect(main._tag).toBe("Conflict");
      expect(yield* ws.readText(file)).toBe(initial);

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "add", item: note("note-1") }],
      });
      const withNote = yield* ws.readText(file);

      const noteCollision = yield* Effect.flip(
        changePlanning(item.id, {
          kind: "fork",
          base,
          value: { kind: "board", plan },
          row: { id: "note-1", x: 0, y: ROW_STEP },
        }),
      );

      expect(noteCollision._tag).toBe("Conflict");
      expect(yield* ws.readText(file)).toBe(withNote);
    }),
);

it.effect(
  "a multi-concept result at 399 items places one row and still records both versions",
  () =>
    Effect.gen(function* () {
      const { item, parent, base, plan } = yield* openBoard();
      const ws = yield* Workspace;
      const book = yield* readPlanning(item);
      const file = item.dir + "/planning.json";
      yield* ws.writeText(file, JSON.stringify({ ...book, canvas: { items: fill(399) } }));

      const { feedback } = yield* requestEdit(item.id, {
        body: "Plan again",
        creative: { kind: "board", parent, base, plan },
      });

      const second = { ...concept, title: "Second", why: "Another angle" };

      const resolved = yield* resolveEdit(item.id, feedback.id, "Two", undefined, {
        concepts: [concept, second],
      });

      const after = yield* readPlanning(resolved);
      const added = after.versions.filter((version) => version.feedbackId === feedback.id);

      expect(added).toHaveLength(2);
      expect(after.canvas?.items).toHaveLength(400);
      expect(rowsOf(after.canvas!).map((entry) => entry.version)).toEqual([added[0]!.id]);
    }),
);

it.effect(
  "a multi-concept result at the 400 item cap records both versions without adding rows",
  () =>
    Effect.gen(function* () {
      const { item, parent, base, plan } = yield* openBoard();
      const ws = yield* Workspace;
      const book = yield* readPlanning(item);
      const file = item.dir + "/planning.json";
      yield* ws.writeText(file, JSON.stringify({ ...book, canvas: { items: fill(400) } }));

      const { feedback } = yield* requestEdit(item.id, {
        body: "Plan again",
        creative: { kind: "board", parent, base, plan },
      });

      const second = { ...concept, title: "Second", why: "Another angle" };

      const resolved = yield* resolveEdit(item.id, feedback.id, "Two", undefined, {
        concepts: [concept, second],
      });

      const after = yield* readPlanning(resolved);
      const added = after.versions.filter((version) => version.feedbackId === feedback.id);

      expect(added).toHaveLength(2);
      expect(after.canvas?.items).toHaveLength(400);
      expect(rowsOf(after.canvas!)).toHaveLength(0);
    }),
);

it.effect("forking into a row refuses a full canvas before writing", () =>
  Effect.gen(function* () {
    const { item, base, plan } = yield* openBoard();
    const ws = yield* Workspace;
    const book = yield* readPlanning(item);
    const file = item.dir + "/planning.json";
    yield* ws.writeText(file, JSON.stringify({ ...book, canvas: { items: fill(400) } }));
    const before = yield* ws.readText(file);

    const failure = yield* Effect.flip(
      changePlanning(item.id, {
        kind: "fork",
        base,
        value: { kind: "board", plan },
        row: { id: "row-new", x: 0, y: ROW_STEP },
      }),
    );

    expect(failure._tag).toBe("InvalidRequest");
    expect(failure.message).toBe("A canvas holds at most 400 items. Remove some first.");
    expect(yield* ws.readText(file)).toBe(before);
  }),
);

it.effect(
  "a replayed identical move or write does not rewrite planning.json or materialize the canvas",
  () =>
    Effect.gen(function* () {
      const { item } = yield* openBoard();
      const ws = yield* Workspace;
      const file = item.dir + "/planning.json";
      const initial = yield* ws.readText(file);

      const noop = yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "move", id: MAIN_ROW, x: 0, y: 0 }],
      });

      expect(noop.canvas).toBeUndefined();
      expect(yield* ws.readText(file)).toBe(initial);

      const added = yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "add", item: note("n1", "same", 5, 6) }],
      });

      const filled = yield* ws.readText(file);

      const replay = yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [
          { op: "move", id: "n1", x: 5, y: 6 },
          { op: "write", id: "n1", text: "same" },
        ],
      });

      expect(replay.revision).toBe(added.revision);
      expect(yield* ws.readText(file)).toBe(filled);
    }),
);

it.effect("concept rows get unique ids when a long request id makes their ids collide", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Long" });
    const { feedback } = yield* requestEdit(item.id, { body: "/storyboard" });
    const longId = "f".repeat(80);

    yield* mutateItem(item.id, (doc) =>
      Effect.succeed({
        ...doc,
        feedback: doc.feedback.map((entry) =>
          entry.id === feedback.id ? { ...entry, id: longId } : entry,
        ),
      }),
    );

    const second = { ...concept, title: "Second", why: "Another angle" };

    yield* resolveEdit(item.id, longId, "Two", undefined, { concepts: [concept, second] });

    const book = yield* readPlanning(yield* getItem(item.id));
    const boards = book.versions.filter((version) => version.value.kind === "board");
    const rows = rowsOf(book.canvas!);

    expect(rows).toHaveLength(boards.length);
    expect(rows.map((row) => row.version)).toEqual(boards.map((version) => version.id));
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  }),
);

it.effect("the planning detail exposes the derived canvas without writing it", () =>
  Effect.gen(function* () {
    const { item, base } = yield* openBoard();
    const ws = yield* Workspace;
    const file = item.dir + "/planning.json";
    const before = yield* ws.readText(file);
    const detail = yield* planningDetail(item);

    if (!("planning" in detail)) throw new Error("Missing planning");

    expect(detail.planning.canvas?.items).toEqual([
      { id: MAIN_ROW, kind: "row", x: 0, y: 0, version: base },
    ]);
    expect(yield* ws.readText(file)).toBe(before);
  }),
);
