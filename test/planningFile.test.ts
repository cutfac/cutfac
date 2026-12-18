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

const openBoard = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Return" });
  const { feedback } = yield* requestEdit(item.id, { body: "Plan", creative: { kind: "board" } });

  return yield* resolveEdit(item.id, feedback.id, "Ready", undefined, { concepts: [concept] });
});

it.effect(
  "writePlanning refuses documents the reader rejects on consistency or created mismatch",
  () =>
    Effect.gen(function* () {
      const item = yield* openBoard();
      const ws = yield* Workspace;
      const file = item.dir + "/planning.json";
      const book = yield* readPlanning(item);
      const before = yield* ws.readText(file);
      const version = book.versions[0]!;
      const draft = { token: "token-1", value: { kind: "ideas" as const, selected: [] } };

      const invalid: Planning[] = [
        { ...book, versions: [version, version] },
        { ...book, current: "missing" },
        { ...book, drafts: [{ ...draft, base: "missing" }] },
        { ...book, drafts: [{ ...draft, base: version.id }] },
        { ...book, created: "another item" },
      ];

      for (const candidate of invalid) {
        const failure = yield* Effect.flip(writePlanning(item, candidate));

        expect(failure).toBeInstanceOf(InvalidRequest);
        expect(yield* ws.readText(file)).toBe(before);
      }
    }),
);
