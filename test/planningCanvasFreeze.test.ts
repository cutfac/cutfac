import { expect } from "bun:test";

import { Effect } from "effect";

import { canvasLayout } from "../src/core/canvasLayout.ts";
import { createItem, type Item } from "../src/core/items.ts";
import type { CanvasItem } from "../src/core/planningCanvas.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("canvas freeze"));

const target: CanvasItem = { id: "target", kind: "note", x: 300, y: 0, text: "" };

const pointer = (to: string): CanvasItem => ({
  id: "pointer",
  kind: "arrow",
  x: 0,
  y: 0,
  start: { x: 0, y: 10 },
  end: { x: 295, y: 10, bind: { to } },
});

const pointerOf = Effect.fnUntraced(function* (item: Item) {
  const book = yield* readPlanning(item);
  const visible = canvasLayout(book).items.find((entry) => entry.id === "pointer");
  const end = visible?.kind === "arrow" ? visible.end : undefined;

  return {
    saved: book.canvas?.items.find((entry) => entry.id === "pointer"),
    end: end && { x: end.x, y: end.y },
  };
});

it.effect(
  "a board write that removes an item freezes the arrows bound to it where they ended",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Board" });

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [
          { op: "add", item: target },
          { op: "add", item: pointer("target") },
        ],
      });

      const bound = yield* pointerOf(item);
      yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "remove", id: "target" }] });
      const frozen = yield* pointerOf(item);

      expect(frozen.saved).not.toHaveProperty("end.bind");
      expect(frozen.end).toEqual(bound.end);
    }),
);

it.effect("an arrow a board write puts back bound to a missing item is frozen", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Board" });

    yield* changePlanning(item.id, {
      kind: "canvas",
      ops: [{ op: "put", item: pointer("gone"), expected: { absent: true } }],
    });

    const { saved, end } = yield* pointerOf(item);

    expect(saved).not.toHaveProperty("end.bind");
    expect(end).toEqual({ x: 295, y: 10 });
  }),
);
