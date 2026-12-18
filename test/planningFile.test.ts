import { expect } from "bun:test";

import { Effect } from "effect";

import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { InvalidRequest } from "../src/core/errors.ts";
import { createItem } from "../src/core/items.ts";
import type { Planning } from "../src/core/planning.ts";
import { readPlanning, writePlanning } from "../src/core/planningStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("planning file"));

const frame = { sketch: "", visual: "Platform", purpose: "Opening", seconds: 2, line: "Go" };

const concept = {
  title: "Return",
  why: "Waiting",
  shots: [frame, { ...frame, visual: "Steps", line: "Stay" }],
};

const note = (id: string) => ({ id, kind: "note" as const, x: 0, y: 0, text: id });

const openBoard = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Return" });
  const { feedback } = yield* requestEdit(item.id, { body: "Plan", creative: { kind: "board" } });

  return yield* resolveEdit(item.id, feedback.id, "Ready", undefined, { concepts: [concept] });
});

it.effect("writePlanning refuses a canvas its reader would reject and keeps the file intact", () =>
  Effect.gen(function* () {
    const item = yield* openBoard();
    const ws = yield* Workspace;
    const file = item.dir + "/planning.json";
    const book = yield* readPlanning(item);
    const before = yield* ws.readText(file);

    const invalid: Planning[] = [
      {
        ...book,
        canvas: { items: Array.from({ length: 401 }, (_, i) => note(`n${i}`)) },
      },
      { ...book, canvas: { items: [note("same"), note("same")] } },
      { ...book, current: "missing" },
    ];

    for (const candidate of invalid) {
      const failure = yield* Effect.flip(writePlanning(item, candidate));

      expect(failure).toBeInstanceOf(InvalidRequest);
      expect(yield* ws.readText(file)).toBe(before);
    }
  }),
);
