import { expect } from "bun:test";

import { Effect } from "effect";

import { applyAgentCanvas } from "../src/core/canvasEdit.ts";
import { rowSize } from "../src/core/canvasLayout.ts";
import { DUPLICATE_GAP } from "../src/core/canvasPlace.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { createItem } from "../src/core/items.ts";
import { MAIN_ROW, ROW_STEP, rowsOf } from "../src/core/planningCanvas.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import type { Concept } from "../src/core/storyboard.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("planning alternatives"));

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

  const resolved = yield* resolveEdit(item.id, feedback.id, "Ready", undefined, {
    concepts: [concept],
  });

  const book = yield* readPlanning(resolved);
  const version = book.versions[0]!;

  if (version.value.kind !== "board") throw new Error("Missing storyboard");

  return { item, parent: feedback.id, base: version.id, plan: version.value.plan };
});

const twoOptions = (plan: Concept) => {
  const first = plan.shots[0]!;
  const changes = (line: string) => [{ ...frame, number: 1, id: first.id!, line }] as const;

  return {
    alternatives: [{ changes: changes("Option A") }, { changes: changes("Option B") }],
  };
};

it.effect(
  "at 399 items both alternatives are saved but a connector moves down for just the one row that fits",
  () =>
    Effect.gen(function* () {
      const { item, parent, base, plan } = yield* openBoard();

      const line = {
        id: "line",
        kind: "line",
        x: -100,
        y: 0,
        start: { x: 120, y: ROW_STEP },
        end: { x: 160, y: ROW_STEP + 20 },
      } as const;

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [
          { op: "add", item: line },
          ...Array.from({ length: 397 }, (_, i) => ({
            op: "add" as const,
            item: note(`note-${i}`),
          })),
        ],
      });

      const { feedback } = yield* requestEdit(item.id, {
        body: "Two options",
        storyboard: { parent, base, plan, selected: [1] },
      });

      const resolved = yield* resolveEdit(item.id, feedback.id, "Two", undefined, twoOptions(plan));
      const book = yield* readPlanning(resolved);
      const added = book.versions.filter((v) => v.feedbackId === feedback.id);

      expect(added).toHaveLength(2);
      expect(rowsOf(book.canvas!).map((row) => row.version)).toEqual([base, added[0]!.id]);
      expect(book.canvas!.items.find((entry) => entry.id === line.id)).toMatchObject({
        ...line,
        y: ROW_STEP,
      });
    }),
);

it.effect(
  "alternatives that push an existing note down keep its revision and an earlier agent change can still be undone",
  () =>
    Effect.gen(function* () {
      const { item, parent, base, plan } = yield* openBoard();
      const step = rowSize(plan.shots.length).height + DUPLICATE_GAP;

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "add", item: note("in-way", "original", 0, step) }],
      });

      const { feedback: agent } = yield* requestEdit(item.id, {
        body: "Rewrite the note",
        canvas: { selected: ["in-way"] },
      });

      yield* applyAgentCanvas(item.id, agent.id, agent.canvas!, {
        ops: [{ op: "write", id: "in-way", text: "agent text" }],
      });

      const before = yield* readPlanning(item);
      const revBefore = before.canvas!.items.find((entry) => entry.id === "in-way")?.rev;

      expect(revBefore).toBeDefined();

      const { feedback } = yield* requestEdit(item.id, {
        body: "Two options",
        storyboard: { parent, base, plan, selected: [1] },
      });

      const resolved = yield* resolveEdit(
        item.id,
        feedback.id,
        "Two options",
        undefined,
        twoOptions(plan),
      );

      const pushed = yield* readPlanning(resolved);
      const moved = pushed.canvas!.items.find((entry) => entry.id === "in-way");

      expect(moved?.y).toBeGreaterThan(step);
      expect(moved?.rev).toBe(revBefore);

      const undone = yield* changePlanning(item.id, {
        kind: "canvas-undo",
        feedback: agent.id,
      });

      const restored = undone.canvas!.items.find((entry) => entry.id === "in-way");

      expect(restored?.kind === "note" ? restored.text : undefined).toBe("original");
      expect(
        undone.canvasChanges?.find((record) => record.feedback === agent.id)?.undone?.skipped,
      ).toEqual([]);
    }),
);

it.effect(
  "storyboard alternatives without a source row stack below the temporary row place and push items down",
  () =>
    Effect.gen(function* () {
      const { item, parent, base, plan } = yield* openBoard();
      const size = rowSize(plan.shots.length);
      const step = size.height + DUPLICATE_GAP;

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [
          { op: "remove", id: MAIN_ROW },
          { op: "add", item: note("in-way", "in-way", 0, 0) },
          { op: "add", item: note("beside", "beside", size.width + 100, 0) },
        ],
      });

      const { feedback } = yield* requestEdit(item.id, {
        body: "Two options",
        storyboard: { parent, base, plan, selected: [1] },
      });

      const resolved = yield* resolveEdit(
        item.id,
        feedback.id,
        "Two options",
        undefined,
        twoOptions(plan),
      );

      const book = yield* readPlanning(resolved);
      const added = book.versions.filter((version) => version.feedbackId === feedback.id);
      const rows = rowsOf(book.canvas!);
      const temporaryTop = -ROW_STEP;

      expect(rows.map((row) => [row.x, row.y, row.version])).toEqual([
        [0, temporaryTop + size.height + DUPLICATE_GAP, added[0]!.id],
        [0, temporaryTop + size.height + DUPLICATE_GAP + step, added[1]!.id],
      ]);

      const items = book.canvas!.items;

      expect(items.find((entry) => entry.id === "in-way")?.y).toBe(step * 2);
      expect(items.find((entry) => entry.id === "beside")?.y).toBe(0);
    }),
);
