// @effect-diagnostics strictEffectProvide:off
import { describe, expect, test } from "bun:test";

import { Effect } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { resolveEdit, resolveEditWithCanvas, requestEdit } from "../src/core/edits.ts";
import { Conflict, InvalidRequest } from "../src/core/errors.ts";
import { fileKey } from "../src/core/fileName.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Canvas resolve order"));

const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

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

const paint = Effect.fnUntraced(function* (file: string, color: string) {
  const ws = yield* Workspace;

  yield* runChecked("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=c=${color}:s=90x60`,
    "-frames:v",
    "1",
    "-update",
    "1",
    yield* ws.abs(file),
  ]);
});

const shot = { seconds: 2, sketch: "", visual: "Pier", purpose: "Opening", line: "" };

const styleBoard = Effect.fnUntraced(function* (withNote = false) {
  const item = yield* createItem({ title: "Harbor" });
  const { feedback } = yield* requestEdit(item.id, { body: "Sketch", creative: { kind: "board" } });

  yield* resolveEdit(item.id, feedback.id, "Ready", undefined, {
    concepts: [{ title: "Harbor", why: "Quiet", shots: [shot, { ...shot, visual: "Boat" }] }],
  });

  if (withNote)
    yield* changePlanning(item.id, {
      kind: "canvas",
      ops: [{ op: "add", item: { id: "n1", kind: "note", x: -400, y: 0, text: "Warm light" } }],
    });

  const version = (yield* readPlanning(item)).versions[0]!;

  if (version.value.kind !== "board") throw new Error("Expected a board");

  const requested = yield* requestEdit(item.id, {
    body: "Paint the boat",
    storyboard: {
      parent: feedback.id,
      base: version.id,
      selected: [2],
      styleFrames: true,
      plan: version.value.plan,
    },
    ...(withNote && { canvas: { selected: ["n1"] } }),
  });

  return {
    item: requested.item,
    feedbackId: requested.feedback.id,
    folder: "artwork/" + fileKey(requested.feedback.id),
  };
});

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

  it.effect("a planning request with canvas ops records its version and applies the change", () =>
    Effect.gen(function* () {
      const item = yield* canvasItem();

      const { feedback } = yield* requestEdit(item.id, {
        body: "Brainstorm these",
        creative: { kind: "ideas" },
        canvas: { selected: ["n1"] },
      });

      const pitch = { title: "Open", hook: "Run", premise: "Run", why: "Cool", seconds: 15 };

      const resolved = yield* resolveEdit(
        item.id,
        feedback.id,
        "Tidied",
        undefined,
        { ideas: [pitch] },
        { ops: [{ op: "write", id: "n1", text: "New label" }] },
      );

      expect(resolved.doc.feedback.find((entry) => entry.id === feedback.id)?.status).toBe(
        "resolved",
      );
      const after = yield* readPlanning(resolved);

      expect(after.versions.at(-1)?.feedbackId).toBe(feedback.id);
      expect(after.canvas?.items.find((entry) => entry.id === "n1")).toMatchObject({
        text: "New label",
      });
    }),
  );

  live("a rejected style frame resolve pins no artwork", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, feedbackId, folder } = yield* styleBoard();
      const src = folder + "/paint.png";
      const working = item.dir + "/" + src;

      yield* ws.mkdir(item.dir + "/" + folder);
      yield* paint(working, "red");

      const failure = yield* Effect.flip(
        resolveEdit(item.id, feedbackId, "Warm paint", undefined, {
          frames: [
            {
              number: 2,
              width: 180,
              height: 320,
              background: "#162031",
              layers: [{ id: "hull", src, x: 500, y: 170, width: 90, height: 60 }],
            },
          ],
        }),
      );

      expect(failure).toBeInstanceOf(InvalidRequest);
      expect(failure.message).toContain("Place each layer inside the frame");
      expect(yield* ws.exists(item.dir + "/history/compositions/assets")).toBe(false);
    }),
  );

  live("a style frame resolve refused in the lock saves none of its canvas change", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const { item, feedbackId, folder } = yield* styleBoard(true);
      const src = folder + "/paint.png";
      const working = item.dir + "/" + src;

      yield* ws.mkdir(item.dir + "/" + folder);
      yield* paint(working, "red");
      const before = yield* ws.readText(planningFile(item));
      let calls = 0;

      const swapInLock = Effect.gen(function* () {
        calls += 1;

        if (calls === 2)
          yield* paint(working, "blue").pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.orDie,
          );
      });

      const failure = yield* Effect.flip(
        resolveEditWithCanvas(
          item.id,
          feedbackId,
          "Warm paint",
          undefined,
          {
            frames: [
              {
                number: 2,
                width: 180,
                height: 320,
                background: "#162031",
                layers: [{ id: "hull", src, x: 80, y: 170, width: 90, height: 60 }],
              },
            ],
          },
          { ops: [{ op: "write", id: "n1", text: "Warm light, low sun" }] },
          swapInLock,
        ),
      );

      expect(calls).toBe(2);
      expect(failure).toBeInstanceOf(Conflict);
      expect(yield* ws.readText(planningFile(item))).toBe(before);
      expect(
        (yield* getItem(item.id)).doc.feedback.find((entry) => entry.id === feedbackId)?.status,
      ).toBe("open");
    }),
  );
});
