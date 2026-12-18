import { describe, expect } from "bun:test";

import { Effect } from "effect";

import { resolveEdit, requestEdit } from "../src/core/edits.ts";
import { InvalidRequest } from "../src/core/errors.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { changePlanning } from "../src/core/planningStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Canvas resolve order"));

const frame = { sketch: "", visual: "Platform", purpose: "Opening", seconds: 2, line: "Go" };

const concept = {
  title: "Return",
  why: "Waiting",
  shots: [frame, { ...frame, visual: "Steps", line: "Stay" }],
};

const canvasItem = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Return" });
  const { feedback } = yield* requestEdit(item.id, { body: "Plan", creative: { kind: "board" } });

  const resolved = yield* resolveEdit(item.id, feedback.id, "Ready", undefined, {
    concepts: [concept],
  });

  yield* changePlanning(resolved.id, {
    kind: "canvas",
    ops: [{ op: "add", item: { id: "n1", kind: "note", x: 0, y: 0, text: "Label the opening" } }],
  });

  return yield* getItem(item.id);
});

const planningFile = (item: { dir: string }) => `${item.dir}/planning.json`;

describe("canvas resolve order", () => {
  it.effect("planning on a non-planning canvas request leaves the canvas untouched", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* canvasItem();

      const { feedback } = yield* requestEdit(item.id, {
        body: "Tidy the label",
        canvas: { selected: ["n1"] },
      });

      const before = yield* ws.readText(planningFile(item));

      const failure = yield* Effect.flip(
        resolveEdit(
          item.id,
          feedback.id,
          "Tidied",
          undefined,
          { concepts: [concept] },
          {
            ops: [{ op: "write", id: "n1", text: "New label" }],
          },
        ),
      );

      expect(failure).toBeInstanceOf(InvalidRequest);
      expect(failure.message).toBe("This request is not a planning request.");
      expect(yield* ws.readText(planningFile(item))).toBe(before);
      expect(
        (yield* getItem(item.id)).doc.feedback.find((entry) => entry.id === feedback.id)?.status,
      ).toBe("open");
    }),
  );

  it.effect(
    "a present-but-invalid planning result leaves a planning request's canvas untouched",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const item = yield* canvasItem();

        const { feedback } = yield* requestEdit(item.id, {
          body: "Brainstorm these",
          creative: { kind: "ideas" },
          canvas: { selected: ["n1"] },
        });

        const before = yield* ws.readText(planningFile(item));

        const failure = yield* Effect.flip(
          resolveEdit(
            item.id,
            feedback.id,
            "Tidied",
            undefined,
            { concepts: [concept] },
            {
              ops: [{ op: "write", id: "n1", text: "New label" }],
            },
          ),
        );

        expect(failure).toBeInstanceOf(InvalidRequest);
        expect(failure.message).toBe(
          "The result does not match this planning request. Only change the requested shots.",
        );
        expect(yield* ws.readText(planningFile(item))).toBe(before);
        expect(
          (yield* getItem(item.id)).doc.feedback.find((entry) => entry.id === feedback.id)?.status,
        ).toBe("open");
      }),
  );
});
