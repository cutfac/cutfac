import { expect, test } from "bun:test";

import { createElement } from "react";

import type { CutFigure } from "../src/core/cutFigure.ts";
import type { Concept, Shot } from "../src/core/storyboard.ts";
import { renderEnglish } from "./renderEnglish.ts";

async function loadPreview() {
  const window = Object.getOwnPropertyDescriptor(globalThis, "window");
  const location = Object.getOwnPropertyDescriptor(globalThis, "location");

  try {
    // The desktop bridge and API client read these when they load; rendering never does. Test files
    // share one module cache, so the client keeps the API base boardServer.ts gives it.
    Object.assign(globalThis, {
      window: new EventTarget(),
      location: new URL("http://localhost/?api=http://cutfac.test"),
    });

    return await import("../web/src/components/editor/plan-preview.tsx");
  } finally {
    if (window) Object.defineProperty(globalThis, "window", window);
    else Reflect.deleteProperty(globalThis, "window");

    if (location) Object.defineProperty(globalThis, "location", location);
    else Reflect.deleteProperty(globalThis, "location");
  }
}

const { CompareBoards } = await loadPreview();

const circle: CutFigure = { id: "circle", kind: "ellipse", x: 0.2, y: 0.2, w: 0.3, h: 0.4 };

const arrow: CutFigure = {
  id: "arrow",
  kind: "arrow",
  start: { x: 0.6, y: 0.8 },
  end: { x: 0.9, y: 0.3 },
};

const board = (figures: readonly CutFigure[] | undefined): Concept => {
  const shot: Shot = {
    id: "moon",
    seconds: 2,
    sketch: "🌙",
    visual: "The moon over the shop",
    line: "",
    purpose: "",
    ...(figures && { figures }),
  };

  return { title: "Moon shop", why: "Story", shots: [shot] };
};

const compare = (left: Concept, right: Concept) =>
  renderEnglish(createElement(CompareBoards, { left, right, edit: undefined }));

test("a cut changed only in its figures shows each side's figures, so the change is visible", () => {
  const markup = compare(board([circle]), board([circle, arrow]));

  expect(markup.match(/data-cut-figures-view/g)).toHaveLength(2);
  expect(markup).toContain('stroke="var(--figure-cut-ink)"');
});

test("a side whose cut has no figures draws no figure layer", () => {
  expect(compare(board(undefined), board([arrow])).match(/data-cut-figures-view/g)).toHaveLength(1);
});
