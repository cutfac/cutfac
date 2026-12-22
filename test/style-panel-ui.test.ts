import { beforeAll, expect, test } from "bun:test";

import { installFakeWindow } from "./canvasWindowDom.ts";

installFakeWindow();

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

let stylePanelOffset: (typeof import("../web/src/components/editor/figures/style-panel.tsx"))["stylePanelOffset"];

let promptContainer: (typeof import("../web/src/components/editor/figures/style-panel.tsx"))["promptContainer"];

beforeAll(async () => {
  ({ stylePanelOffset, promptContainer } =
    await import("../web/src/components/editor/figures/style-panel.tsx"));
});

const panelHeight = 40;

const panelWidth = 200;

const stage = { left: 0, top: 100, right: 1000, bottom: 900 };

function placed(panel: Box, offset: { lift: number; shift: number }): Box {
  const left = panel.left + offset.shift;

  return {
    left,
    right: left + panel.right - panel.left,
    top: panel.bottom - offset.lift - (panel.bottom - panel.top),
    bottom: panel.bottom - offset.lift,
  };
}

const overlaps = (a: Box, b: Box) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

test("the style panel lifts above prompt controls without moving sideways at normal zoom", () => {
  const panel = { left: 400, top: 700, right: 600, bottom: 740 };
  const prompt = { left: 380, top: 680, right: 620, bottom: 720 };
  const space = { panel, toolsTop: 760, stage, obstacles: [prompt] };

  expect(stylePanelOffset(space)).toEqual({ lift: 80, shift: 0 });
  expect(
    stylePanelOffset({ ...space, avoid: { left: 400, top: 900, right: 600, bottom: 950 } }),
  ).toEqual({ lift: 80, shift: 0 });
});

test("a zoomed landscape cut moves the style panel above the artwork, centered", () => {
  const box = 892;
  const artwork = { left: 100, top: 300, right: 900, bottom: 900 };
  const prompt = { left: 350, top: 820, right: 650, bottom: 880 };
  const panel = { left: 400, top: box - panelHeight, right: 400 + panelWidth, bottom: box };

  const offset = stylePanelOffset({
    panel,
    toolsTop: box + 8,
    stage: { ...stage, bottom: box },
    obstacles: [prompt],
    avoid: artwork,
  });

  const rect = placed(panel, offset);

  expect(offset).toEqual({ lift: 600, shift: 0 });
  expect(rect.bottom).toBeLessThanOrEqual(artwork.top - 8);
  expect(rect.bottom).toBeLessThanOrEqual(prompt.top);
  expect(rect.top).toBeGreaterThanOrEqual(108);
});

test("a zoomed portrait cut with side room docks the style panel beside it", () => {
  const box = 892;
  const artwork = { left: 380, top: 120, right: 620, bottom: 890 };
  const prompt = { left: 350, top: 820, right: 650, bottom: 880 };
  const panel = { left: 400, top: box - panelHeight, right: 400 + panelWidth, bottom: box };

  const offset = stylePanelOffset({
    panel,
    toolsTop: box + 8,
    stage: { ...stage, bottom: box },
    obstacles: [prompt],
    avoid: artwork,
  });

  const rect = placed(panel, offset);

  expect(offset.shift).not.toBe(0);
  expect(rect.left).toBeGreaterThanOrEqual(stage.left + 8);
  expect(rect.right).toBeLessThanOrEqual(stage.right - 8);
  expect(overlaps(rect, artwork)).toBe(false);
  expect(overlaps(rect, prompt)).toBe(false);
});

test("a cramped stage docks the style panel at its top with minimal artwork overlap", () => {
  const box = 492;
  const artwork = { left: 8, top: 120, right: 992, bottom: 490 };
  const prompt = { left: 350, top: 440, right: 650, bottom: 480 };
  const panel = { left: 400, top: box - panelHeight, right: 400 + panelWidth, bottom: box };

  const offset = stylePanelOffset({
    panel,
    toolsTop: box + 8,
    stage: { ...stage, bottom: box },
    obstacles: [prompt],
    avoid: artwork,
  });

  const rect = placed(panel, offset);

  expect(offset).toEqual({ lift: 344, shift: 0 });
  expect(rect.top).toBe(108);
  expect(rect.bottom).toBeLessThanOrEqual(prompt.top);
});

test("a short pane docks the style panel beside a prompt its clamped lift still covers", () => {
  const box = 492;
  const prompt = { left: 350, top: 120, right: 650, bottom: 460 };
  const panel = { left: 400, top: box - panelHeight, right: 400 + panelWidth, bottom: box };

  const offset = stylePanelOffset({
    panel,
    toolsTop: box + 8,
    stage: { ...stage, bottom: 500 },
    obstacles: [prompt],
  });

  const rect = placed(panel, offset);

  expect(offset.shift).not.toBe(0);
  expect(overlaps(rect, prompt)).toBe(false);
  expect(rect.left).toBeGreaterThanOrEqual(stage.left + 8);
  expect(rect.right).toBeLessThanOrEqual(stage.right - 8);
});

test("a bottom prompt cleared by baseLift still offers side docking off the artwork", () => {
  const box = 892;
  const artwork = { left: 10, top: 100, right: 990, bottom: 840 };
  const prompt = { left: 350, top: 820, right: 650, bottom: 880 };
  const panel = { left: 400, top: box - panelHeight, right: 400 + panelWidth, bottom: box };

  const offset = stylePanelOffset({
    panel,
    toolsTop: box + 8,
    stage,
    obstacles: [prompt],
    avoid: artwork,
  });

  const rect = placed(panel, offset);

  expect(offset.lift).toBe(0);
  expect(offset.shift).not.toBe(0);
  expect(overlaps(rect, artwork)).toBe(false);
  expect(overlaps(rect, prompt)).toBe(false);
});

test("a compact floating prompt resolves its obstacle wrapper instead of the stage", () => {
  const box = 492;
  const promptRect = { left: 350, top: 120, right: 650, bottom: 460 };

  const stageNode = document.createElement("div");
  const stageControl = document.createElement("div");
  Object.assign(stageControl, {
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 900 }),
  });
  stageNode.appendChild(stageControl);

  const promptNode = document.createElement("div");
  const promptControl = document.createElement("div");
  Object.assign(promptControl, { getBoundingClientRect: () => promptRect });
  promptNode.appendChild(promptControl);

  const textarea = document.createElement("textarea");
  Object.assign(textarea, {
    closest: (selector: string) => (selector === ".absolute" ? stageNode : null),
  });

  const canvas = document.createElement("div");
  Object.assign(canvas, {
    querySelector: (selector: string) => {
      if (selector === "[data-story-prompt]") return promptNode;

      if (selector === "textarea[name=prompt]") return textarea;

      return null;
    },
  });

  const prompt = promptContainer(canvas);

  expect(prompt).toBe(promptNode);
  expect(prompt).not.toBe(stageNode);

  const panel = { left: 400, top: box - panelHeight, right: 400 + panelWidth, bottom: box };

  const offset = stylePanelOffset({
    panel,
    toolsTop: box + 8,
    stage: { ...stage, bottom: 500 },
    obstacles: Array.from(prompt?.children ?? []).map((node) => node.getBoundingClientRect()),
  });

  const rect = placed(panel, offset);

  expect(offset.shift).not.toBe(0);
  expect(overlaps(rect, promptRect)).toBe(false);
});
