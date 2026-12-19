import { expect } from "bun:test";

import { Effect } from "effect";

import { buildEditPrompt } from "../src/core/editPrompt.ts";
import { recordMedia } from "../src/core/historyMedia.ts";
import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import type { Concept } from "../src/core/storyboard.ts";
import type { StyleFrame } from "../src/core/styleFrame.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("production-finish"));

const frame: StyleFrame = {
  width: 180,
  height: 320,
  background: "#162031",
  layers: [
    {
      kind: "image",
      id: "sky",
      src: `history/compositions/assets/${"a".repeat(64)}.png`,
      x: 90,
      y: 160,
      width: 180,
      height: 320,
    },
  ],
};

const shot = {
  id: "open",
  seconds: 2,
  sketch: "",
  visual: "Wide pier at dawn",
  line: "",
  purpose: "Set the place",
};

const planOf = (framed: boolean): Concept => ({
  title: "Harbor",
  why: "Quiet",
  shots: [framed ? { ...shot, frame } : shot],
});

const rerunOfSavedProduction = Effect.fnUntraced(function* (framed: boolean) {
  const ws = yield* Workspace;
  const { id } = yield* createItem({ title: "Harbor" });

  const { feedback } = yield* addFeedback(id, {
    body: "Produce the harbor film",
    creative: { kind: "produce", base: "v1", row: "main", plan: planOf(framed) },
  });

  const item = yield* getItem(id);

  yield* ws.writeText(`${item.dir}/Film.mp4`, "film");
  yield* recordMedia(item, [{ media: "Film.mp4", start: true }], {
    cause: "edit",
    feedbackId: feedback.id,
  });

  return yield* buildEditPrompt(yield* getItem(id), feedback);
});

it.effect("a rerun of a saved production with style frames checks them before resolving", () =>
  Effect.gen(function* () {
    const prompt = yield* rerunOfSavedProduction(true);

    expect(prompt).toContain("This production's film is already saved.");
    expect(prompt).toContain("Call check_style_frames with this feedbackId");
  }),
);

it.effect("a rerun of a saved production without style frames reviews it against the plan", () =>
  Effect.gen(function* () {
    const prompt = yield* rerunOfSavedProduction(false);

    expect(prompt).toContain("This production's film is already saved.");
    expect(prompt).toContain("Review it against the plan");
    expect(prompt).not.toContain("Call check_style_frames with this feedbackId");
  }),
);
