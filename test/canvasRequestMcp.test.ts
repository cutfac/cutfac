import { describe, expect } from "bun:test";

import { Effect, Layer, Schema } from "effect";

import { CanvasLayout, CanvasSelectionView } from "../src/core/canvasLayout.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { createItem } from "../src/core/items.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { mcpServer } from "./mcpClient.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Canvas MCP"), fakeAgents));

const frame = { sketch: "", visual: "Platform", purpose: "Opening", seconds: 2, line: "Go" };

const concept = {
  title: "Return",
  why: "Waiting",
  shots: [frame, { ...frame, visual: "Steps", line: "Stay" }],
};

const note = (id: string, text: string) => ({
  id,
  kind: "note" as const,
  x: 0,
  y: 0,
  text,
});

const openBoard = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Return" });
  const { feedback } = yield* requestEdit(item.id, { body: "Plan", creative: { kind: "board" } });

  yield* resolveEdit(item.id, feedback.id, "Ready", undefined, { concepts: [concept] });

  return item;
});

const canvasItem = Effect.fnUntraced(function* () {
  const item = yield* openBoard();

  yield* changePlanning(item.id, {
    kind: "canvas",
    ops: [{ op: "add", item: note("n1", "Label the opening") }],
  });

  return item;
});

describe("canvas MCP tools", () => {
  it.live(
    "a mixed reply draws inside a cut and points to it on the canvas; the selection follows the row",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const item = yield* openBoard();
        const [version] = (yield* readPlanning(item)).versions;

        if (version?.value.kind !== "board") throw new Error("Missing storyboard");
        const plan = version.value.plan;
        const shot = plan.shots[0]!;
        const to = { row: "main", cut: shot.id! };

        const { feedback } = yield* requestEdit(item.id, {
          body: "Block the opening and point to it",
          storyboard: { parent: version.feedbackId, base: version.id, plan, selected: [1] },
          canvas: { selected: [] },
        });

        const figures = [
          { id: "actor", kind: "ellipse", x: 0.2, y: 0.1, w: 0.25, h: 0.4 },
          {
            id: "walk",
            kind: "arrow",
            start: { x: 0.4, y: 0.3, to: "actor" },
            end: { x: 0.9, y: 0.3 },
          },
        ] as const;

        const server = yield* mcpServer(ws.root);

        yield* server.call(
          "resolve_feedback",
          {
            item: item.id,
            feedbackId: feedback.id,
            resolution: "Marked the opening",
            planning: { changes: [{ ...shot, number: 1, figures }] },
            canvas: {
              ops: [
                {
                  op: "add",
                  figure: {
                    id: "pointer",
                    kind: "arrow",
                    color: "orange",
                    text: "Opening",
                    start: { x: -200, y: 220 },
                    end: { to },
                  },
                },
              ],
            },
          },
          Schema.Struct({ ok: Schema.Boolean }),
        );

        yield* changePlanning(item.id, {
          kind: "canvas",
          ops: [{ op: "move", id: "main", x: 300, y: 0 }],
        });

        const { canvas } = yield* server.call(
          "get_item",
          { id: item.id },
          Schema.Struct({ canvas: CanvasLayout }),
        );

        const row = canvas.items.find((entry) => entry.kind === "row");
        const pointer = canvas.items.find((entry) => entry.id === "pointer");

        expect(row?.cuts[0]?.figures).toEqual(figures);
        expect(pointer).toMatchObject({
          kind: "arrow",
          color: "orange",
          text: "Opening",
          start: { x: -200, y: 220 },
          end: { x: 310.5, y: 220, to },
        });
        expect(pointer!.x + pointer!.w).toBeCloseTo(311.75);

        yield* requestEdit(item.id, {
          body: "Change the label",
          canvas: { selected: ["pointer"] },
        });

        const listed = yield* server.call(
          "list_open_feedback",
          {},
          Schema.Struct({ feedback: Schema.Array(Schema.Struct({ canvas: CanvasSelectionView })) }),
        );

        expect(listed.feedback[0]?.canvas.selected).toEqual([pointer!]);
      }),
    20_000,
  );

  it.live(
    "get_item shows the canvas layout and keeps canvas fields out of planning",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const item = yield* canvasItem();

        const { feedback } = yield* requestEdit(item.id, {
          body: "Rewrite the note",
          canvas: { selected: ["n1"] },
        });

        yield* resolveEdit(item.id, feedback.id, "Rewrote the note", undefined, undefined, {
          ops: [{ op: "write", id: "n1", text: "The opening beat" }],
        });

        const server = yield* mcpServer(ws.root);

        const detail = yield* server.call(
          "get_item",
          { id: item.id },
          Schema.Struct({
            canvas: Schema.Struct({
              units: Schema.String,
              items: Schema.Array(
                Schema.Struct({
                  id: Schema.String,
                  kind: Schema.String,
                  x: Schema.Finite,
                  y: Schema.Finite,
                  w: Schema.Finite,
                  h: Schema.Finite,
                  text: Schema.optional(Schema.String),
                }),
              ),
            }),
            planning: Schema.Struct({
              version: Schema.Finite,
              versions: Schema.Array(Schema.Unknown),
              drafts: Schema.Array(Schema.Unknown),
              canvas: Schema.optional(Schema.Unknown),
              canvasChanges: Schema.optional(Schema.Unknown),
            }),
          }),
        );

        expect(detail.canvas.items.find((entry) => entry.id === "n1")).toMatchObject({
          kind: "note",
          text: "The opening beat",
        });
        expect(detail.planning.versions.length).toBeGreaterThan(0);
        expect(detail.planning.canvas).toBeUndefined();
        expect(detail.planning.canvasChanges).toBeUndefined();
      }),
    20_000,
  );

  it.live(
    "list_open_feedback adds the selection view for a canvas request",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const item = yield* canvasItem();

        const { feedback } = yield* requestEdit(item.id, {
          body: "Tidy these",
          canvas: { selected: ["n1"] },
        });

        const server = yield* mcpServer(ws.root);

        const listed = yield* server.call(
          "list_open_feedback",
          {},
          Schema.Struct({
            feedback: Schema.Array(
              Schema.Struct({
                item: Schema.String,
                canvas: Schema.optional(
                  Schema.Struct({
                    whole: Schema.Boolean,
                    revision: Schema.Finite,
                    selected: Schema.Array(
                      Schema.Struct({
                        id: Schema.String,
                        kind: Schema.String,
                        text: Schema.optional(Schema.String),
                      }),
                    ),
                    missing: Schema.Array(Schema.String),
                    changedSinceRequest: Schema.Array(Schema.String),
                  }),
                ),
                feedback: Schema.Struct({ id: Schema.String }),
              }),
            ),
          }),
        );

        const entry = listed.feedback.find((candidate) => candidate.feedback.id === feedback.id);

        expect(entry?.canvas).toMatchObject({
          whole: false,
          selected: [{ id: "n1", kind: "note", text: "Label the opening" }],
          missing: [],
          changedSinceRequest: [],
        });
      }),
    20_000,
  );

  it.live(
    "resolve_feedback returns an error for canvas on a plain request and the applied summary on a canvas request",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const item = yield* canvasItem();
        const plain = yield* requestEdit(item.id, { body: "Make it" });
        const server = yield* mcpServer(ws.root);

        const refused = yield* server.request(
          "tools/call",
          {
            name: "resolve_feedback",
            arguments: {
              item: item.id,
              feedbackId: plain.feedback.id,
              resolution: "Done",
              canvas: { ops: [{ op: "add", note: { x: 0, y: 0, text: "hi" } }] },
            },
          },
          Schema.Struct({ isError: Schema.optional(Schema.Boolean) }),
        );

        expect(refused.isError).toBe(true);

        const canvasRequest = yield* requestEdit(item.id, {
          body: "Rewrite the note",
          canvas: { selected: ["n1"] },
        });

        const resolved = yield* server.call(
          "resolve_feedback",
          {
            item: item.id,
            feedbackId: canvasRequest.feedback.id,
            resolution: "Rewrote the note",
            canvas: { ops: [{ op: "write", id: "n1", text: "The opening beat" }] },
          },
          Schema.Struct({
            ok: Schema.Boolean,
            canvas: Schema.optional(
              Schema.Struct({
                changed: Schema.Array(Schema.String),
                added: Schema.Array(Schema.String),
                removed: Schema.Array(Schema.String),
                skipped: Schema.Array(Schema.Unknown),
                replay: Schema.Boolean,
              }),
            ),
          }),
        );

        expect(resolved.ok).toBe(true);
        expect(resolved.canvas).toEqual({
          changed: ["n1"],
          added: [],
          removed: [],
          skipped: [],
          replay: false,
        });
        const book = yield* readPlanning(item);

        expect(book.canvas?.items.find((entry) => entry.id === "n1")).toMatchObject({
          text: "The opening beat",
        });
      }),
    20_000,
  );
});
