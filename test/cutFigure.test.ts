import { expect, test } from "bun:test";

import { Schema } from "effect";

import { Shot, StoryboardEdit, StorySelection } from "../src/core/storyboard.ts";

const shot = { sketch: "", visual: "Door", line: "", purpose: "Opening", seconds: 2 };

const box = { id: "door", kind: "rect", x: 0.1, y: 0.2, w: 0.2, h: 0.7 } as const;

test("a shot drops a blank box label but rejects a standalone text with nothing to show", () => {
  const read = Schema.decodeSync(Shot);

  expect(read({ ...shot, figures: [{ ...box, text: "" }] }).figures).toEqual([box]);
  expect(() =>
    read({ ...shot, figures: [{ id: "name", kind: "text", x: 0, y: 0, text: "" }] }),
  ).toThrow(/non-empty text/);
});

test("a cut rejects ambiguous ids and dangling or connector targets but permits forward references", () => {
  const read = Schema.decodeSync(Shot);

  const arrow = {
    id: "entry",
    kind: "arrow",
    start: { x: 0, y: 0 },
    end: { x: 0.1, y: 0.5, to: box.id },
  } as const;

  const line = {
    id: box.id,
    kind: "line",
    start: { x: 0, y: 0 },
    end: { x: 0.5, y: 0.5 },
  } as const;

  expect(read({ ...shot, figures: [arrow, box] }).figures).toEqual([arrow, box]);
  expect(() => read({ ...shot, figures: [box, line] })).toThrow(/unique ID/);
  expect(() => read({ ...shot, figures: [arrow] })).toThrow(/invalid target: door/);
  expect(() => read({ ...shot, figures: [arrow, line] })).toThrow(/invalid target: door/);
});

test("cut-local figure ids cannot be selected across two shots, in snapshots or in submitted edits", () => {
  const plan = {
    title: "Return",
    why: "Reveal the entrance",
    shots: [
      { ...shot, figures: [box] },
      { ...shot, figures: [box] },
    ],
  };

  const both = { selected: [1, 2], figures: [box.id] } as const;

  expect(() => Schema.decodeSync(StorySelection)(both)).toThrow(/exactly one cut/);
  expect(() => Schema.decodeSync(StoryboardEdit)({ plan, ...both })).toThrow(/exactly one cut/);
  expect(Schema.decodeSync(StoryboardEdit)({ plan, ...both, selected: [1] }).figures).toEqual([
    box.id,
  ]);
});
