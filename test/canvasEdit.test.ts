import { expect } from "bun:test";

import { Effect } from "effect";

import { applyAgentCanvas, prepareCanvasRequest } from "../src/core/canvasEdit.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { InvalidRequest } from "../src/core/errors.ts";
import { createItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("canvas edit"));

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

it.effect("canvas ops for a request not on the item are refused without writing", () =>
  Effect.gen(function* () {
    const item = yield* openBoard();
    const ws = yield* Workspace;
    const file = item.dir + "/planning.json";
    const request = yield* prepareCanvasRequest(item.id, { selected: [] });
    const before = yield* ws.readText(file);

    const failure = yield* Effect.flip(
      applyAgentCanvas(item.id, "ghost-request", request, {
        ops: [{ op: "add", note: { x: 0, y: 0, text: "note" } }],
      }),
    );

    expect(failure).toBeInstanceOf(InvalidRequest);
    expect(failure.message).toBe(
      "This request is not on this item. Ask for more in a new request.",
    );
    expect(yield* ws.readText(file)).toBe(before);
  }),
);

it.effect("canvas ops on a resolved request are refused as resolved", () =>
  Effect.gen(function* () {
    const item = yield* openBoard();
    const ws = yield* Workspace;
    const file = item.dir + "/planning.json";

    const { feedback } = yield* requestEdit(item.id, {
      body: "What is on the board?",
      canvas: { selected: [] },
    });

    yield* resolveEdit(item.id, feedback.id, "An empty board");

    const request = feedback.canvas!;
    const before = yield* ws.readText(file);

    const failure = yield* Effect.flip(
      applyAgentCanvas(item.id, feedback.id, request, {
        ops: [{ op: "add", note: { x: 0, y: 0, text: "note" } }],
      }),
    );

    expect(failure).toBeInstanceOf(InvalidRequest);
    expect(failure.message).toBe(
      "This request is already resolved. Ask for more in a new request.",
    );
    expect(yield* ws.readText(file)).toBe(before);
  }),
);
