import { describe, expect } from "bun:test";

import { Effect } from "effect";

import { acceptEdit } from "../src/core/editAccept.ts";
import { editDir } from "../src/core/editFiles.ts";
import { buildEditPrompt } from "../src/core/editPrompt.ts";
import { approveEdit, resolveEdit, resolveEditWithCanvas, requestEdit } from "../src/core/edits.ts";
import { beginEdit } from "../src/core/editWaiting.ts";
import { InvalidRequest } from "../src/core/errors.ts";
import { readHistory } from "../src/core/historyStore.ts";
import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import { MAIN_ROW } from "../src/core/planningCanvas.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Canvas requests"));

const frame = { sketch: "", visual: "Platform", purpose: "Opening", seconds: 2, line: "Go" };

const concept = {
  title: "Return",
  why: "Waiting",
  shots: [frame, { ...frame, visual: "Steps", line: "Stay" }],
};

const film = {
  version: 1,
  output: "[9x16] Return.mp4",
  width: 144,
  height: 256,
  fps: { num: 30, den: 1 },
  scenes: [{ id: "opening", frames: 30, background: "#221122", layers: [] }],
};

const note = (id: string, text: string, x = 0, y = 0) => ({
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
  const version = book.versions[0];

  if (version === undefined || version.value.kind !== "board") {
    throw new Error("Missing storyboard");
  }

  return { item, parent: feedback.id, base: version.id, plan: version.value.plan };
});

const canvasItem = Effect.fnUntraced(function* () {
  const board = yield* openBoard();

  const book = yield* changePlanning(board.item.id, {
    kind: "canvas",
    ops: [{ op: "add", item: note("n1", "Label the opening") }],
  });

  return { ...board, item: yield* getItem(board.item.id), book };
});

describe("canvas requests", () => {
  it.effect("stores the selected ids at the planning revision and refuses an unknown id", () =>
    Effect.gen(function* () {
      const { item, book } = yield* canvasItem();

      const requested = yield* requestEdit(item.id, {
        body: "Tidy these",
        canvas: { selected: ["n1"] },
      });

      expect(requested.feedback.canvas).toEqual({
        selected: ["n1"],
        revision: book.revision ?? 0,
        fingerprints: { n1: expect.any(String) },
      });

      const stored = yield* getItem(item.id);
      expect(stored.doc.feedback.at(-1)?.canvas).toEqual(requested.feedback.canvas);

      const before = stored.doc.feedback.length;

      const failure = yield* Effect.flip(
        requestEdit(item.id, { body: "Tidy these", canvas: { selected: ["gone"] } }),
      );

      expect(failure).toBeInstanceOf(InvalidRequest);
      expect((yield* getItem(item.id)).doc.feedback).toHaveLength(before);
    }),
  );

  it.effect("a canvas request the board's agent runs copies no code or media before or after", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item } = yield* canvasItem();
      yield* ws.writeText(`${item.dir}/composition.json`, JSON.stringify(film));
      yield* ws.writeText(`${item.dir}/[9x16] clip.mp4`, "footage");
      const pick = { agent: "claude" as const };

      const tidy = yield* acceptEdit(
        item.id,
        { body: "Tidy the notes", canvas: { selected: [] } },
        pick,
      );

      yield* beginEdit(item.id, tidy.feedback.id);
      yield* approveEdit(item.id, tidy.feedback.id);

      expect(yield* ws.exists(editDir(item, tidy.feedback.id))).toBe(false);
      expect((yield* readHistory(yield* getItem(item.id))).versions).toEqual([]);

      yield* ws.writeText(`${item.dir}/composition.json`, "{ broken");

      const again = yield* acceptEdit(
        item.id,
        { body: "Group them", canvas: { selected: [] } },
        pick,
      );

      const begun = yield* beginEdit(item.id, again.feedback.id);

      expect(begun.feedback.waiting).toBeUndefined();
    }),
  );

  it.effect("refuses canvas ops on a request that is not about the canvas", () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Plain" });
      const { feedback } = yield* requestEdit(item.id, { body: "Make it" });

      const failure = yield* Effect.flip(
        resolveEdit(item.id, feedback.id, "Done", undefined, undefined, {
          ops: [{ op: "add", note: { x: 0, y: 0, text: "hi" } }],
        }),
      );

      expect(failure).toBeInstanceOf(InvalidRequest);
      expect(failure.message).toBe("This request is not about the canvas; leave out canvas.");
      expect((yield* getItem(item.id)).doc.feedback[0]?.status).toBe("open");
    }),
  );

  it.effect("applies canvas ops without planning and returns what changed", () =>
    Effect.gen(function* () {
      const { item, book } = yield* canvasItem();

      const { feedback } = yield* requestEdit(item.id, {
        body: "Tidy the label",
        canvas: { selected: ["n1"] },
      });

      const result = yield* resolveEditWithCanvas(
        item.id,
        feedback.id,
        "Rewrote the note",
        undefined,
        undefined,
        { ops: [{ op: "write", id: "n1", text: "The opening beat" }] },
      );

      expect(result.canvas).toEqual({
        changed: ["n1"],
        added: [],
        removed: [],
        skipped: [],
        replay: false,
      });
      expect(result.item.doc.feedback.find((entry) => entry.id === feedback.id)?.status).toBe(
        "resolved",
      );
      const after = yield* readPlanning(result.item);

      expect(after.versions).toEqual(book.versions);
      expect(after.canvas?.items.find((entry) => entry.id === "n1")).toMatchObject({
        text: "The opening beat",
      });
    }),
  );

  it.effect("resolves a canvas request with no canvas ops as a text answer", () =>
    Effect.gen(function* () {
      const { item } = yield* canvasItem();

      const { feedback } = yield* requestEdit(item.id, {
        body: "What is on the canvas?",
        canvas: { selected: ["n1"] },
      });

      const resolved = yield* resolveEdit(item.id, feedback.id, "One note about the opening");

      expect(resolved.doc.feedback.find((entry) => entry.id === feedback.id)?.status).toBe(
        "resolved",
      );
    }),
  );

  it.effect(
    "a mixed storyboard and canvas request resolves with canvas only and leaves the storyboard alone",
    () =>
      Effect.gen(function* () {
        const { item, parent, base, plan } = yield* openBoard();
        const before = yield* readPlanning(item);

        const { feedback } = yield* requestEdit(item.id, {
          body: "Arrange the row",
          storyboard: { parent, base, plan, selected: [1] },
          canvas: { selected: [MAIN_ROW] },
        });

        const result = yield* resolveEditWithCanvas(
          item.id,
          feedback.id,
          "Moved the row",
          undefined,
          undefined,
          { ops: [{ op: "move", id: MAIN_ROW, x: 40, y: 10 }] },
        );

        expect(result.canvas).toEqual({
          changed: [MAIN_ROW],
          added: [],
          removed: [],
          skipped: [],
          replay: false,
        });
        const after = yield* readPlanning(result.item);

        expect(after.versions).toEqual(before.versions);
        expect(after.versions.some((version) => version.feedbackId === feedback.id)).toBe(false);
        expect(after.canvas?.items.find((entry) => entry.id === MAIN_ROW)).toMatchObject({
          x: 40,
          y: 10,
        });
        expect(result.item.doc.feedback.find((entry) => entry.id === feedback.id)?.status).toBe(
          "resolved",
        );
      }),
  );

  it.effect("a creative conversation chat with canvas resolves without planning", () =>
    Effect.gen(function* () {
      const { item, book } = yield* canvasItem();

      const { feedback } = yield* requestEdit(item.id, {
        body: "Tidy the label please",
        creative: { kind: "board", conversation: true },
        canvas: { selected: ["n1"] },
      });

      const resolved = yield* resolveEdit(item.id, feedback.id, "Tidied it", undefined, undefined, {
        ops: [{ op: "write", id: "n1", text: "New label" }],
      });

      expect(resolved.doc.feedback.find((entry) => entry.id === feedback.id)?.status).toBe(
        "resolved",
      );

      const after = yield* readPlanning(resolved);

      expect(after.canvas?.items.find((entry) => entry.id === "n1")).toMatchObject({
        text: "New label",
      });
      expect(after.versions).toEqual(book.versions);
    }),
  );

  it.effect(
    "ideas and /storyboard requests with canvas still require their planning result and leave the canvas",
    () =>
      Effect.gen(function* () {
        const { item } = yield* canvasItem();

        const ideas = yield* requestEdit(item.id, {
          body: "Brainstorm these",
          creative: { kind: "ideas" },
          canvas: { selected: ["n1"] },
        });

        const refusedIdeas = yield* Effect.flip(
          resolveEdit(item.id, ideas.feedback.id, "Tidied", undefined, undefined, {
            ops: [{ op: "write", id: "n1", text: "New label" }],
          }),
        );

        expect(refusedIdeas).toBeInstanceOf(InvalidRequest);
        expect(refusedIdeas.message).toContain("Include the planning result");

        const slash = yield* requestEdit(item.id, {
          body: "/storyboard a new film",
          canvas: { selected: ["n1"] },
        });

        const refusedSlash = yield* Effect.flip(
          resolveEdit(item.id, slash.feedback.id, "Tidied", undefined, undefined, {
            ops: [{ op: "write", id: "n1", text: "New label" }],
          }),
        );

        expect(refusedSlash).toBeInstanceOf(InvalidRequest);
        expect(refusedSlash.message).toContain("Include the planning result");

        const after = yield* readPlanning(yield* getItem(item.id));

        expect(after.canvas?.items.find((entry) => entry.id === "n1")).toMatchObject({
          text: "Label the opening",
        });
        expect(after.canvasChanges ?? []).toEqual([]);
      }),
  );

  it.effect("two concurrent addFeedback calls with the same requestKey create one request", () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Race" });

      const results = yield* Effect.all(
        [
          addFeedback(item.id, { body: "First", requestKey: "race-key" }),
          addFeedback(item.id, { body: "Second", requestKey: "race-key" }),
        ],
        { concurrency: 2 },
      );

      expect(results[0].feedback.id).toBe(results[1].feedback.id);

      const stored = yield* getItem(item.id);

      expect(stored.doc.feedback).toHaveLength(1);
      expect(stored.doc.feedback[0]?.requestKey).toBe("race-key");
    }),
  );

  it.effect("a repeated addFeedback returns the stored request after its selection is gone", () =>
    Effect.gen(function* () {
      const { item } = yield* canvasItem();
      const input = { body: "Tidy it", canvas: { selected: ["n1"] }, requestKey: "kept" };
      const first = yield* addFeedback(item.id, input);
      yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "remove", id: "n1" }] });

      const again = yield* addFeedback(item.id, input);

      expect(again.feedback.id).toBe(first.feedback.id);
    }),
  );
});

describe("canvas prompts", () => {
  it.effect(
    "a canvas-only prompt shows the selected items and canvas ops without media targets",
    () =>
      Effect.gen(function* () {
        const { item } = yield* canvasItem();

        const requested = yield* requestEdit(item.id, {
          body: "Tidy these",
          canvas: { selected: ["n1"] },
        });

        const prompt = yield* buildEditPrompt(requested.item, requested.feedback);

        expect(prompt).toContain("Tidy these");
        expect(prompt).toContain('"id":"n1"');
        expect(prompt).toContain("Label the opening");
        expect(prompt).toContain("resolve_feedback");
        expect(prompt).toContain("canvas: {ops: [...]}");
        expect(prompt).toContain("24 units");
        expect(prompt).toContain("undo");
        expect(prompt).toContain("after asking");
        expect(prompt).toContain("If nothing on the canvas should change");
        expect(prompt).toContain("ask with it");
        expect(prompt).toContain("Write your reply and any question");
        expect(prompt).toContain("```question");

        for (const op of ["add", "move", "resize", "write", "cut", "remove"]) {
          expect(prompt).toContain('{op:"' + op + '"');
        }

        expect(prompt).not.toContain("The item has no video yet");
        expect(prompt).not.toContain("Render an H.264");
        expect(prompt).not.toContain("verify_item");
        expect(prompt).not.toContain("review_media");
        expect(prompt).not.toContain("For requested media deliverables");
      }),
  );

  it.effect(
    "a mixed storyboard and canvas prompt keeps storyboard revise lines and adds arranging guidance",
    () =>
      Effect.gen(function* () {
        const { item, parent, base, plan } = yield* openBoard();

        const requested = yield* requestEdit(item.id, {
          body: "Tidy the opening and layout",
          storyboard: { parent, base, plan, selected: [1] },
          canvas: { selected: [MAIN_ROW] },
        });

        const prompt = yield* buildEditPrompt(requested.item, requested.feedback);

        expect(prompt).toContain("Revise the supplied storyboard");
        expect(prompt).toContain('"id":"' + MAIN_ROW + '"');
        expect(prompt).toContain("24 units");
        expect(prompt).toContain(
          "If the request is only about arranging, leave out planning; the selected cuts stay as they are.",
        );
      }),
  );

  it.effect("a canvas prompt names selected items changed on the board after the request", () =>
    Effect.gen(function* () {
      const { item } = yield* canvasItem();

      const requested = yield* requestEdit(item.id, {
        body: "Tidy these",
        canvas: { selected: ["n1"] },
      });

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "move", id: "n1", x: 120, y: 80 }],
      });

      const prompt = yield* buildEditPrompt(requested.item, requested.feedback);

      expect(prompt).toContain(
        "Changed on the board after the request; ops on these are skipped, leave them as they are and mention them in your resolution: n1",
      );
    }),
  );

  it.effect("a canvas prompt names selected items no longer on the canvas", () =>
    Effect.gen(function* () {
      const { item } = yield* canvasItem();

      const requested = yield* requestEdit(item.id, {
        body: "Tidy these",
        canvas: { selected: ["n1"] },
      });

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "remove", id: "n1" }],
      });

      const prompt = yield* buildEditPrompt(requested.item, requested.feedback);

      expect(prompt).toContain("No longer on the canvas: n1");
    }),
  );

  it.effect("creative chat with the whole canvas selected adds a short canvas paragraph", () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Ideas" });

      const requested = yield* requestEdit(item.id, {
        body: "Brainstorm openings",
        creative: { kind: "auto" },
        canvas: { selected: [] },
      });

      const prompt = yield* buildEditPrompt(requested.item, requested.feedback);

      expect(prompt).toContain("the request targets the whole canvas");
      expect(prompt).toContain("get_item.canvas");
      expect(prompt).toContain("resolve_feedback.canvas");
      expect(prompt).toContain("planning as today");
    }),
  );
});
