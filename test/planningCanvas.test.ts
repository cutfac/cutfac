import { expect } from "bun:test";

import { Effect } from "effect";

import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { createItem } from "../src/core/items.ts";
import { canvasOf, MAIN_ROW, ROW_STEP, rowsOf } from "../src/core/planningCanvas.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("canvas"));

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

const canvasRow = (id: string, version: string, x = 0, y = 0) => ({
  id,
  kind: "row" as const,
  x,
  y,
  version,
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

  return { item, parent: feedback.id, base: version.id, plan: version.value.plan };
});

it.effect(
  "an old planning.json without a canvas stays untouched on read and on a no-op canvas op, and opens as one main row",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Old plan" });
      const file = item.dir + "/planning.json";
      const versionId = "old/0/result";

      const old = JSON.stringify({
        version: 1,
        created: item.doc.created ?? "",
        current: versionId,
        versions: [
          {
            id: versionId,
            feedbackId: "old",
            index: 0,
            at: "2026-01-01T00:00:00.000Z",
            value: { kind: "board", plan: concept },
          },
        ],
        drafts: [],
      });

      yield* ws.writeText(file, old);

      const book = yield* readPlanning(item);
      expect(book.canvas).toBeUndefined();
      expect(canvasOf(book).items).toEqual([
        { id: MAIN_ROW, kind: "row", x: 0, y: 0, version: versionId },
      ]);
      expect(yield* ws.readText(file)).toBe(old);

      const unchanged = yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "remove", id: "missing" }],
      });

      expect(unchanged.canvas).toBeUndefined();
      expect(yield* ws.readText(file)).toBe(old);
    }),
);

it.effect("canvas note edits persist, materialize the main row, and ignore a replayed add", () =>
  Effect.gen(function* () {
    const { item, base } = yield* openBoard();

    const first = yield* changePlanning(item.id, {
      kind: "canvas",
      ops: [{ op: "add", item: note("n1", "first", 10, 20) }],
    });

    expect(first.canvas?.items).toEqual([
      { id: MAIN_ROW, kind: "row", x: 0, y: 0, version: base },
      { ...note("n1", "first", 10, 20), rev: 2 },
    ]);

    const moved = yield* changePlanning(item.id, {
      kind: "canvas",
      ops: [{ op: "move", id: "n1", x: 30, y: 40 }],
    });

    expect(moved.canvas?.items.find((entry) => entry.id === "n1")).toMatchObject({ x: 30, y: 40 });

    const written = yield* changePlanning(item.id, {
      kind: "canvas",
      ops: [{ op: "write", id: "n1", text: "later" }],
    });

    expect(written.canvas?.items.find((entry) => entry.id === "n1")).toMatchObject({
      text: "later",
    });

    const persisted = yield* readPlanning(item);
    expect(rowsOf(persisted.canvas!)).toEqual([
      { id: MAIN_ROW, kind: "row", x: 0, y: 0, version: base },
    ]);
    expect(persisted.canvas?.items.find((entry) => entry.id === "n1")).toMatchObject({
      id: "n1",
      kind: "note",
      x: 30,
      y: 40,
      text: "later",
    });

    const replayed = yield* changePlanning(item.id, {
      kind: "canvas",
      ops: [{ op: "add", item: note("n1", "duplicate", 99, 99) }],
    });

    expect(replayed.revision).toBe(persisted.revision);
    expect(replayed.canvas).toEqual(persisted.canvas);

    yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "remove", id: "n1" }] });
    const removed = yield* readPlanning(item);
    expect(removed.canvas?.items).toEqual([
      { id: MAIN_ROW, kind: "row", x: 0, y: 0, version: base },
    ]);
  }),
);

it.effect(
  "canvas show refuses a stale expectation and row adds refuse missing or non-board versions",
  () =>
    Effect.gen(function* () {
      const { item, base, plan } = yield* openBoard();
      yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note("c") }] });

      const forked = yield* changePlanning(item.id, {
        kind: "fork",
        base,
        value: { kind: "board", plan },
      });

      const copy = forked.versions.at(-1)!;
      expect(copy.id).not.toBe(base);
      expect(copy.origin).toBe("copy");
      expect(rowsOf(forked.canvas!).map((row) => row.id)).toEqual([MAIN_ROW]);

      const stale = yield* Effect.flip(
        changePlanning(item.id, {
          kind: "canvas",
          ops: [{ op: "show", id: MAIN_ROW, version: copy.id, expected: "stale" }],
        }),
      );

      expect(stale._tag).toBe("Conflict");

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "show", id: MAIN_ROW, version: copy.id, expected: base }],
      });
      expect(
        rowsOf((yield* readPlanning(item)).canvas!).find((row) => row.id === MAIN_ROW)?.version,
      ).toBe(copy.id);

      const missing = yield* Effect.flip(
        changePlanning(item.id, {
          kind: "canvas",
          ops: [{ op: "add", item: canvasRow("row-missing", "missing", 0, ROW_STEP) }],
        }),
      );

      expect(missing._tag).toBe("Conflict");

      const ideas = yield* createItem({ title: "Ideas" });

      const { feedback } = yield* requestEdit(ideas.id, {
        body: "Suggest",
        creative: { kind: "ideas" },
      });

      const ready = yield* resolveEdit(ideas.id, feedback.id, "Ideas", undefined, {
        ideas: [{ title: "Spring", premise: "New growth", hook: "Bud", why: "Bright", seconds: 4 }],
      });

      const ideasBook = yield* readPlanning(ready);

      const nonBoard = yield* Effect.flip(
        changePlanning(ideas.id, {
          kind: "canvas",
          ops: [{ op: "add", item: canvasRow("row-ideas", ideasBook.current!, 0, ROW_STEP) }],
        }),
      );

      expect(nonBoard._tag).toBe("Conflict");
    }),
);

it.effect("a checkpoint advances the row on its base and leaves a forked row on its copy", () =>
  Effect.gen(function* () {
    const { item, base, plan } = yield* openBoard();
    yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note("canvas") }] });

    const forked = yield* changePlanning(item.id, {
      kind: "fork",
      base,
      value: { kind: "board", plan },
      row: { id: "row-fork", x: 0, y: ROW_STEP },
    });

    const copy = forked.versions.at(-1)!;

    const draft = yield* changePlanning(item.id, {
      kind: "draft",
      base,
      expected: null,
      value: { kind: "board", plan: { ...plan, title: "Next" } },
    });

    const token = draft.drafts[0]!.token;
    yield* changePlanning(item.id, { kind: "checkpoint", base, expected: token });
    const book = yield* readPlanning(item);
    const rows = rowsOf(book.canvas!);
    expect(rows.find((row) => row.id === MAIN_ROW)?.version).toBe(token);
    expect(rows.find((row) => row.id === "row-fork")?.version).toBe(copy.id);
    expect(book.versions.find((version) => version.id === token)?.origin).toBe("edit");
  }),
);

it.effect("a draft saved into a version by the next request moves its canvas row too", () =>
  Effect.gen(function* () {
    const { item, parent, base, plan } = yield* openBoard();
    yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note("canvas") }] });

    const draft = yield* changePlanning(item.id, {
      kind: "draft",
      base,
      expected: null,
      value: { kind: "board", plan: { ...plan, title: "Final" } },
    });

    const token = draft.drafts[0]!.token;
    yield* requestEdit(item.id, {
      body: "Make this",
      creative: { kind: "produce", parent, base, plan: { ...plan, title: "Final" } },
    });
    const book = yield* readPlanning(item);
    expect(book.current).toBe(token);
    expect(rowsOf(book.canvas!).find((row) => row.id === MAIN_ROW)?.version).toBe(token);
  }),
);

it.effect("choosing a version with a saved draft moves its canvas row onto the copy", () =>
  Effect.gen(function* () {
    const { item, base, plan } = yield* openBoard();
    yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note("canvas") }] });
    yield* changePlanning(item.id, {
      kind: "draft",
      base,
      expected: null,
      value: { kind: "board", plan: { ...plan, title: "Unfinished" } },
    });
    const picked = yield* changePlanning(item.id, { kind: "select", base, expected: base });
    const copy = picked.versions.at(-1)!;
    expect(copy.id).not.toBe(base);
    expect(copy.origin).toBe("copy");
    expect(picked.current).toBe(copy.id);
    expect(rowsOf(picked.canvas!).find((row) => row.id === MAIN_ROW)?.version).toBe(copy.id);
  }),
);

it.effect("an agent revision advances the row on its base", () =>
  Effect.gen(function* () {
    const { item, parent, base, plan } = yield* openBoard();
    yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note("canvas") }] });

    const { feedback } = yield* requestEdit(item.id, {
      body: "Change the opening",
      storyboard: { parent, base, plan, selected: [1] },
    });

    const resolved = yield* resolveEdit(item.id, feedback.id, "New first line", undefined, {
      changes: [{ ...frame, number: 1, id: plan.shots[0]!.id!, line: "Wait" }],
    });

    const book = yield* readPlanning(resolved);
    const result = book.versions.at(-1)!;
    expect(result.feedbackId).toBe(feedback.id);
    const rows = rowsOf(book.canvas!);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.version).toBe(result.id);
  }),
);

it.effect(
  "an ideas reply to a board-based request leaves the canvas row on its board version",
  () =>
    Effect.gen(function* () {
      const { item, parent, base } = yield* openBoard();
      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "add", item: note("canvas") }],
      });

      const { feedback } = yield* requestEdit(item.id, {
        body: "Two alternative openings",
        creative: { kind: "ideas", parent, base },
      });

      const resolved = yield* resolveEdit(item.id, feedback.id, "Ideas", undefined, {
        ideas: [{ title: "Open on the sign", premise: "p", hook: "h", why: "w", seconds: 4 }],
      });

      const book = yield* readPlanning(resolved);
      const result = book.versions.at(-1)!;
      expect(result.value.kind).toBe("ideas");
      expect(book.current).toBe(result.id);
      const rows = rowsOf(book.canvas!);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.version).toBe(base);
    }),
);

it.effect(
  "a board result based on the working row becomes current and advances its row after an ideas reply",
  () =>
    Effect.gen(function* () {
      const { item, parent, base, plan } = yield* openBoard();
      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "add", item: note("canvas") }],
      });

      const ideas = yield* requestEdit(item.id, {
        body: "Two alternative openings",
        creative: { kind: "ideas", parent, base },
      });

      const withIdeas = yield* resolveEdit(item.id, ideas.feedback.id, "Ideas", undefined, {
        ideas: [{ title: "Open on the sign", premise: "p", hook: "h", why: "w", seconds: 4 }],
      });

      const ideasBook = yield* readPlanning(withIdeas);
      expect(ideasBook.current).not.toBe(base);
      expect(rowsOf(ideasBook.canvas!)[0]?.version).toBe(base);

      const { feedback } = yield* requestEdit(item.id, {
        body: "Change the opening",
        storyboard: { parent, base, plan, selected: [1] },
      });

      const resolved = yield* resolveEdit(item.id, feedback.id, "New first line", undefined, {
        changes: [{ ...frame, number: 1, id: plan.shots[0]!.id!, line: "Wait" }],
      });

      const book = yield* readPlanning(resolved);
      const result = book.versions.at(-1)!;
      expect(result.value.kind).toBe("board");
      expect(book.current).toBe(result.id);
      const rows = rowsOf(book.canvas!);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.version).toBe(result.id);
    }),
);

it.effect("a late agent result leaves a row on its base while a draft is pending", () =>
  Effect.gen(function* () {
    const { item, parent, base, plan } = yield* openBoard();
    yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note("canvas") }] });

    const { feedback } = yield* requestEdit(item.id, {
      body: "Change the opening",
      storyboard: { parent, base, plan, selected: [1] },
    });

    const draft = yield* changePlanning(item.id, {
      kind: "draft",
      base,
      expected: null,
      value: { kind: "board", plan: { ...plan, title: "Unfinished" } },
    });

    const resolved = yield* resolveEdit(item.id, feedback.id, "New first line", undefined, {
      changes: [{ ...frame, number: 1, id: plan.shots[0]!.id!, line: "Wait" }],
    });

    const book = yield* readPlanning(resolved);
    expect(book.current).toBe(base);
    expect(book.drafts.map((entry) => entry.token)).toEqual([draft.drafts[0]!.token]);
    expect(book.versions).toHaveLength(2);
    expect(rowsOf(book.canvas!).find((row) => row.id === MAIN_ROW)?.version).toBe(base);
  }),
);

it.effect(
  "a multi-concept storyboard places one row per concept and an identical replay changes nothing",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Concepts" });
      const { feedback } = yield* requestEdit(item.id, { body: "/storyboard" });
      const second = { ...concept, title: "Second", why: "Another angle" };
      const result = { concepts: [concept, second] as const };
      yield* resolveEdit(item.id, feedback.id, "Two", undefined, result);
      let book = yield* readPlanning(item);
      const boards = book.versions.filter((version) => version.value.kind === "board");
      expect(boards).toHaveLength(2);
      const rows = rowsOf(book.canvas!);
      expect(rows).toHaveLength(boards.length);
      expect(rows.map((row) => row.version)).toEqual(boards.map((version) => version.id));
      const versionsBefore = book.versions.map((version) => version.id);
      const canvasBefore = book.canvas;
      yield* resolveEdit(item.id, feedback.id, "Two", undefined, result);
      book = yield* readPlanning(item);
      expect(book.versions.map((version) => version.id)).toEqual(versionsBefore);
      expect(book.canvas).toEqual(canvasBefore);
      expect(rowsOf(book.canvas!)).toHaveLength(2);
    }),
);

it.effect("forking with a row creates a copy and a row once", () =>
  Effect.gen(function* () {
    const { item, base, plan } = yield* openBoard();

    const change = {
      kind: "fork" as const,
      base,
      value: { kind: "board" as const, plan },
      row: { id: "row-copy", x: 20, y: ROW_STEP },
    };

    const first = yield* changePlanning(item.id, change);
    const copy = first.versions.at(-1)!;
    expect(copy.id).not.toBe(base);
    expect(copy.origin).toBe("duplicate");
    expect(first.canvas?.items).toEqual([
      { id: MAIN_ROW, kind: "row", x: 0, y: 0, version: base },
      { id: "row-copy", kind: "row", x: 20, y: ROW_STEP, version: copy.id, rev: 2 },
    ]);

    const versionsBefore = first.versions.map((version) => version.id);
    const second = yield* changePlanning(item.id, change);
    expect(second.versions.map((version) => version.id)).toEqual(versionsBefore);
    expect(second.canvas).toEqual(first.canvas);
    const persisted = yield* readPlanning(item);
    expect(persisted.versions.map((version) => version.id)).toEqual(versionsBefore);
    expect(rowsOf(persisted.canvas!)).toHaveLength(2);
  }),
);

it.effect("concurrent canvas ops both persist", () =>
  Effect.gen(function* () {
    const { item } = yield* openBoard();
    yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note("seed") }] });

    yield* Effect.all(
      [
        changePlanning(item.id, {
          kind: "canvas",
          ops: [{ op: "add", item: note("a", "A") }],
        }),
        changePlanning(item.id, {
          kind: "canvas",
          ops: [{ op: "add", item: note("b", "B") }],
        }),
      ],
      { concurrency: 2 },
    );

    const book = yield* readPlanning(item);
    expect(book.canvas?.items.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([MAIN_ROW, "seed", "a", "b"]),
    );
  }),
);

it.effect("a concurrent draft save and canvas op both persist", () =>
  Effect.gen(function* () {
    const { item, base, plan } = yield* openBoard();
    yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note("seed") }] });

    yield* Effect.all(
      [
        changePlanning(item.id, {
          kind: "draft",
          base,
          expected: null,
          value: { kind: "board", plan: { ...plan, title: "Draft" } },
        }),
        changePlanning(item.id, {
          kind: "canvas",
          ops: [{ op: "add", item: note("concurrent", "C", 5, 6) }],
        }),
      ],
      { concurrency: 2 },
    );

    const book = yield* readPlanning(item);
    expect(book.drafts).toHaveLength(1);
    expect(book.drafts[0]?.value).toMatchObject({ kind: "board", plan: { title: "Draft" } });
    expect(book.canvas?.items.find((entry) => entry.id === "concurrent")).toMatchObject({
      kind: "note",
      x: 5,
      y: 6,
      text: "C",
    });
  }),
);
