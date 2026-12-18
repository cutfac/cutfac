import { expect, test } from "bun:test";

import { Effect, Schema } from "effect";

import { buildEditPrompt } from "../src/core/editPrompt.ts";
import { requestEdit } from "../src/core/edits.ts";
import { InvalidRequest } from "../src/core/errors.ts";
import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import { FeedbackInput } from "../src/core/schema.ts";
import type { Concept } from "../src/core/storyboard.ts";
import { STYLE_CHECK_FILE, styleCheckFolder } from "../src/core/styleCheckSchema.ts";
import type { StyleFrame } from "../src/core/styleFrame.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("shot-context"));

const hash = (letter: string) => letter.repeat(64);

const frame: StyleFrame = {
  width: 180,
  height: 320,
  background: "#162031",
  layers: [
    {
      kind: "image",
      id: "sky",
      src: `history/compositions/assets/${hash("a")}.png`,
      x: 90,
      y: 80,
      width: 180,
      height: 160,
    },
    {
      kind: "image",
      id: "boat",
      src: `history/compositions/assets/${hash("b")}.png`,
      x: 80,
      y: 170,
      width: 90,
      height: 60,
    },
  ],
};

const plan: Concept = {
  title: "Harbor",
  why: "Quiet",
  shots: [
    {
      id: "open",
      seconds: 2,
      sketch: "",
      visual: "Wide pier at dawn",
      line: "",
      purpose: "Set the place",
    },
    {
      id: "leave",
      seconds: 2,
      sketch: "",
      visual: "Boat at the dock",
      line: "We leave at six",
      purpose: "Promise the trip",
      frame,
    },
  ],
};

const harbor = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Harbor" });

  const board = yield* addFeedback(item.id, {
    body: "Plan the harbor film",
    creative: { kind: "board", plan },
  });

  const production = yield* addFeedback(item.id, {
    body: "Produce the harbor film",
    creative: { kind: "produce", base: "v1", row: "main", plan },
  });

  return { item, production: production.feedback.id, board: board.feedback.id };
});

it.effect("stores a chosen cut with its actual number in the production plan", () =>
  Effect.gen(function* () {
    const { item, production } = yield* harbor();

    const { feedback } = yield* requestEdit(item.id, {
      body: "Make the boat warmer",
      shot: { production, shot: "leave", number: 7 },
    });

    const stored = (yield* getItem(item.id)).doc.feedback.find((entry) => entry.id === feedback.id);

    expect(stored?.shot).toEqual({ production, shot: "leave", number: 2 });
  }),
);

it.effect("rejects a cut outside the named production plan and stores nothing", () =>
  Effect.gen(function* () {
    const { item, production, board } = yield* harbor();
    const before = (yield* getItem(item.id)).doc.feedback.length;

    for (const shot of [
      { production, shot: "gone", number: 1 },
      { production: "missing-request", shot: "leave", number: 2 },
      { production: board, shot: "leave", number: 2 },
    ]) {
      const rejected = yield* Effect.flip(requestEdit(item.id, { body: "Tweak the cut", shot }));

      expect(rejected).toBeInstanceOf(InvalidRequest);
      expect(rejected.message).toBe(
        "That storyboard cut is no longer in the production plan. Pick it again.",
      );
      expect((yield* getItem(item.id)).doc.feedback.length).toBe(before);
    }
  }),
);

test("a storyboard cut cannot point at a storyboard or planning request", () => {
  const decode = Schema.decodeUnknownSync(FeedbackInput);
  const shot = { production: "p1", shot: "leave", number: 2 };

  for (const input of [
    { body: "Tweak", shot, storyboard: { plan, selected: [1] } },
    { body: "Tweak", shot, creative: { kind: "ideas" } },
    { body: "Tweak", shot, creative: { kind: "auto" } },
    { body: "Tweak", shot, creative: { kind: "produce", plan } },
  ]) {
    expect(() => decode(input)).toThrow("A storyboard cut can only point at a video edit");
  }
});

it.effect(
  "the edit prompt carries the cut's intent, line, visual, style frame and last check",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, production } = yield* harbor();

      const requested = yield* requestEdit(item.id, {
        body: "Make the boat warmer",
        shot: { production, shot: "leave", number: 2 },
      });

      const first = yield* buildEditPrompt(requested.item, requested.feedback);

      expect(first).toContain(
        `Storyboard cut: this request is about cut 2 of the storyboard behind production request ${production} (plan version v1, row main)`,
      );
      expect(first).toContain("- Intent: Promise the trip");
      expect(first).toContain("- Line: We leave at six");
      expect(first).toContain("- Visual: Boat at the dock");
      expect(first).toContain(
        `- Style frame 180×320 on #162031: sky (${yield* ws.abs(`${item.dir}/${frame.layers[0]!.src}`)}) center 90,80 size 180×160; boat (${yield* ws.abs(`${item.dir}/${frame.layers[1]!.src}`)}) center 80,170 size 90×60`,
      );
      expect(first).toContain(
        "Keep this cut's approved composition, color and texture unless the request asks to change them. The marked range is the cut's current span in the film.",
      );
      expect(first).not.toContain("- Last style check:");

      const pair = `${styleCheckFolder(production)}/pair-1.jpg`;

      yield* ws.writeText(
        `${item.dir}/${styleCheckFolder(production)}/${STYLE_CHECK_FILE}`,
        JSON.stringify({
          version: 1,
          production,
          at: "2026-01-01T00:00:00Z",
          shots: [
            {
              shot: "leave",
              number: 2,
              frame: 12,
              by: "agent",
              time: 1.5,
              state: "differs",
              layers: [
                {
                  layer: "boat",
                  planned: { x: 80, y: 170, width: 90, height: 60 },
                  issues: ["resized", "apart"],
                  apartFrom: ["sky"],
                },
              ],
              pair,
              note: "Warm light shifts the bow",
            },
          ],
          notes: [],
        }),
      );

      yield* ws.writeText(`${item.dir}/${pair}`, "pair");

      const second = yield* buildEditPrompt(requested.item, requested.feedback);

      expect(second).toContain(
        `- Last style check: differs at frame 12 (1.5s), chosen by agent; note: Warm light shifts the bow; pair image ${yield* ws.abs(`${item.dir}/${pair}`)}; issues: boat resized, apart from sky`,
      );
    }),
);

it.effect("a corrupt pair path in check.json does not fail the edit prompt", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { item, production } = yield* harbor();

    const requested = yield* requestEdit(item.id, {
      body: "Make the boat warmer",
      shot: { production, shot: "leave", number: 2 },
    });

    yield* ws.writeText(
      `${item.dir}/${styleCheckFolder(production)}/${STYLE_CHECK_FILE}`,
      JSON.stringify({
        version: 1,
        production,
        at: "2026-01-01T00:00:00Z",
        shots: [
          {
            shot: "leave",
            number: 2,
            frame: 12,
            by: "agent",
            state: "differs",
            layers: [],
            pair: "../../x.jpg",
          },
        ],
        notes: [],
      }),
    );

    const prompt = yield* buildEditPrompt(requested.item, requested.feedback);

    expect(prompt).toContain("Storyboard cut: this request is about cut 2");
    expect(prompt).toContain("- Last style check: differs at frame 12, chosen by agent");
    expect(prompt).not.toContain("pair image");
  }),
);
