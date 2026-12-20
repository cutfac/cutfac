import { expect, test } from "bun:test";

import { promptPlacement } from "../web/src/lib/prompt-place.ts";

const pane = { paneHeight: 600, barHeight: 32, promptHeight: 48, gap: 10 };

test("a note near the bottom pans up just enough to keep the prompt below, off the row above", () => {
  const placement = promptPlacement({ ...pane, selectionTop: 460, selectionBottom: 580 });

  expect(placement.promptTop).toBe(590);
  expect(placement.panBy).toBe(38);
  expect(placement.bar).toBe("above");
});

test("a selection at the top stacks the bar between the selection and prompt without panning", () => {
  const placement = promptPlacement({ ...pane, selectionTop: 12, selectionBottom: 212 });

  expect(placement.bar).toBe("below");
  expect(placement.barTop).toBe(222);
  expect(placement.promptTop).toBe(264);
  expect(placement.panBy).toBe(0);
});

test("a row above a note pushes the bar below and pans only the extra space needed", () => {
  const placement = promptPlacement({
    ...pane,
    selectionTop: 425,
    selectionBottom: 535,
    aboveBlocked: true,
  });

  expect(placement.bar).toBe("below");
  expect(placement.barTop).toBe(545);
  expect(placement.promptTop).toBe(587);
  expect(placement.panBy).toBe(35);
});

test("making room for a tall selection never pans its top out of view", () => {
  const placement = promptPlacement({ ...pane, selectionTop: 50, selectionBottom: 600 });

  expect(placement.bar).toBe("below");
  expect(placement.panBy).toBe(50);
});
