import { expect, test } from "bun:test";

import { createActor } from "xstate";

import { storyMachine } from "../web/src/lib/story-machine.ts";

const cut = { selected: [1] as const, shotIds: ["door"] };

const color = { ...cut, styleFrames: true } as const;

test("switching tabs keeps both the content and color drafts for the same cut", () => {
  const actor = createActor(storyMachine).start();

  try {
    actor.send({ type: "select", target: cut });
    actor.send({ type: "write", text: "Open the door" });
    actor.send({ type: "cancel" });
    actor.send({ type: "select", target: color });
    expect(actor.getSnapshot().context.text).toBe("");
    actor.send({ type: "write", text: "Paint it red" });

    for (const target of [cut, color, cut]) {
      actor.send({ type: "select", target, text: actor.getSnapshot().context.text });
      expect(actor.getSnapshot().context.text).toBe(
        target === cut ? "Open the door" : "Paint it red",
      );
    }
  } finally {
    actor.stop();
  }
});

test("widening to an empty selection moves the draft instead of leaving a copy behind", () => {
  const all = { selected: [1, 2] as const, styleFrames: true } as const;
  const first = createActor(storyMachine).start();

  first.send({ type: "select", target: color });
  first.send({ type: "write", text: "abc" });
  first.send({ type: "select", target: all, text: first.getSnapshot().context.text });
  first.send({ type: "cancel" });
  const drafts = first.getSnapshot().context.drafts;
  first.stop();

  const restored = createActor(storyMachine, { input: { drafts } }).start();

  try {
    restored.send({ type: "select", target: all });
    expect(restored.getSnapshot().context.text).toBe("abc");
    restored.send({ type: "select", target: color });
    expect(restored.getSnapshot().context.text).toBe("");
  } finally {
    restored.stop();
  }
});

test("a note-only selection leaves a removed cut's request waiting for the next cut", () => {
  const actor = createActor(storyMachine).start();

  try {
    actor.send({ type: "select", target: cut });
    actor.send({ type: "write", text: "open the door" });
    actor.send({ type: "lost" });
    actor.send({ type: "select", items: ["note"] });
    const note = actor.getSnapshot().context.text;
    actor.send({ type: "write", text: "note text" });
    actor.send({ type: "select", target: { selected: [1], shotIds: ["hall"] }, items: [] });
    expect([note, actor.getSnapshot().context.text]).toEqual(["", "open the door"]);
    actor.send({ type: "select", items: ["note"] });
    expect(actor.getSnapshot().context.text).toBe("note text");
  } finally {
    actor.stop();
  }
});
