import { expect, test } from "bun:test";

import type { CanvasSelectionView, LayoutItem } from "../src/core/canvasLayout.ts";
import { canvasInstructions, creativeCanvasParagraph } from "../src/core/canvasPrompt.ts";

const note = (id: string): LayoutItem => ({
  id,
  kind: "note",
  x: 0,
  y: 0,
  w: 240,
  h: 176,
  text: id,
});

const row = (id: string): LayoutItem => ({
  id,
  kind: "row",
  x: 0,
  y: 0,
  w: 400,
  h: 392,
  version: "v1",
  current: true,
  title: "Row",
  cuts: [],
});

const selection = (selected: LayoutItem[]): CanvasSelectionView => ({
  revision: 0,
  whole: false,
  selected,
  missing: [],
  changedSinceRequest: [],
});

const instructions = (view: CanvasSelectionView) =>
  canvasInstructions(view, "Korean", false).join("\n");

test("a multi-item selection defaults to arranging and forbids text rewrites and extra notes", () => {
  const prompt = instructions(selection([note("a"), note("b")]));

  expect(prompt).toContain("Default scope for this selection is arranging");
  expect(prompt).toContain("Do not rewrite note or cut text");
  expect(prompt).toContain(
    "do not add notes unless the request asks for a label, title or heading",
  );
  expect(prompt).toContain("Explicit wording in the request wins");
  expect(prompt).toContain("Repeating the same request must converge");
});

test("a selected row defaults to arranging", () => {
  const prompt = instructions(selection([row("main")]));

  expect(prompt).toContain("Default scope for this selection is arranging");
});

test("a single selected note defaults to rewriting its text in place", () => {
  const prompt = instructions(selection([note("a")]));

  expect(prompt).toContain("Default scope for a single selected item is its text");
  expect(prompt).toContain("rewrite that item's text in place");
  expect(prompt).toContain("without moving or resizing it");
});

test("whole-canvas chat states the arranging default and convergence", () => {
  const prompt = creativeCanvasParagraph({ ...selection([]), whole: true }).join("\n");

  expect(prompt).toContain("Default scope is arranging");
  expect(prompt).toContain("Repeating the same request must converge");
});

test("the prompt asks the agent to report each skipped op with its reason", () => {
  const prompt = instructions(selection([note("a")]));
  const chat = creativeCanvasParagraph({ ...selection([]), whole: true }).join("\n");

  for (const text of [prompt, chat]) {
    expect(text).toContain("canvas.skipped");
    expect(text).toContain("a note already on the canvas");
    expect(text).toContain("the user changed it after asking");
  }
});
