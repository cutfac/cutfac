import { expect, test } from "bun:test";

import { storyPageBlocked } from "../web/src/components/editor/creative-page.ts";

test("a merge preview closes the planning page so the stage and its banner show", () => {
  const clear = { editing: false, history: false, preview: false, merging: false };

  expect(storyPageBlocked(clear)).toBe(false);
  expect(storyPageBlocked({ ...clear, editing: true })).toBe(true);
  expect(storyPageBlocked({ ...clear, history: true })).toBe(true);
  expect(storyPageBlocked({ ...clear, preview: true })).toBe(true);
  expect(storyPageBlocked({ ...clear, merging: true })).toBe(true);
});
