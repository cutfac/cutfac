import { expect, test } from "bun:test";

import { viewportSelection } from "../web/src/components/editor/viewport-selection.ts";
import { installFakeWindow } from "./canvasWindowDom.ts";

installFakeWindow();

const viewportModule = () => import("../web/src/components/editor/story-viewport.ts");

const shots = [
  { id: "shot:a", number: 1 },
  { id: "shot:b", number: 2 },
];

const nodeIds = ["row:row-1", "shot:a", "shot:b", "free:note-1", "free:ref-1"];

test("viewport selection covers selected cuts and canvas items, with cuts alone driving the fit", () => {
  const cutsOnly = viewportSelection(shots, { selected: [2] }, [], nodeIds);
  expect(cutsOnly).toEqual({ cuts: ["shot:b"], anchor: ["shot:b"] });

  const noteOnly = viewportSelection(shots, undefined, ["note-1"], nodeIds);
  expect(noteOnly).toEqual({ cuts: [], anchor: ["free:note-1"] });

  const rowOnly = viewportSelection(shots, undefined, ["row-1"], nodeIds);
  expect(rowOnly).toEqual({ cuts: [], anchor: ["row:row-1"] });

  const mixed = viewportSelection(shots, { selected: [1] }, ["note-1", "row-1"], nodeIds);
  expect(mixed).toEqual({
    cuts: ["shot:a"],
    anchor: ["shot:a", "row:row-1", "free:note-1"],
  });
});

const pane = { width: 960, height: 780 };

const rect = { x: 0, y: 100, width: 266, height: 312 };

const cut9 = { x: 2522, y: 544, width: 266, height: 312 };

test("plain cut clicks and shift clicks keep the current viewport at low zoom", async () => {
  const { storyViewportAction } = await viewportModule();

  for (const zoom of [0.32, 0.61]) {
    expect(
      storyViewportAction({
        mode: "asking",
        rect: cut9,
        viewport: { x: -20, y: 40, zoom },
        pane,
        room: 178,
        framing: "stay",
        pickedCount: 1,
        hasPrevious: false,
      }),
    ).toEqual({ kind: "keep" });
  }
});

test("an explicit jump frames a low-zoom or off-screen cut and keeps one already readable in view", async () => {
  const { storyViewportAction } = await viewportModule();

  const zoomedOut = storyViewportAction({
    mode: "asking",
    rect,
    viewport: { x: 100, y: 100, zoom: 0.32 },
    pane,
    room: 178,
    framing: "jump",
    pickedCount: 1,
    hasPrevious: false,
  });

  expect(zoomedOut.kind).toBe("frame");

  if (zoomedOut.kind === "frame") expect(zoomedOut.viewport.zoom).toBeCloseTo(1.25);

  const offscreen = storyViewportAction({
    mode: "asking",
    rect,
    viewport: { x: 1400, y: 0, zoom: 0.7 },
    pane,
    room: 178,
    framing: "jump",
    pickedCount: 1,
    hasPrevious: false,
  });

  expect(offscreen.kind).toBe("frame");

  if (offscreen.kind === "frame") expect(offscreen.viewport.zoom).toBeCloseTo(1.25);

  const readable = storyViewportAction({
    mode: "asking",
    rect,
    viewport: { x: 100, y: 50, zoom: 0.7 },
    pane,
    room: 178,
    framing: "jump",
    pickedCount: 1,
    hasPrevious: false,
  });

  expect(readable).toEqual({ kind: "keep" });
});

test("preserve framing keeps companion framing even when a cut is off-screen", async () => {
  const { storyViewportAction } = await viewportModule();

  expect(
    storyViewportAction({
      mode: "asking",
      rect: cut9,
      viewport: { x: 0, y: 0, zoom: 0.61 },
      pane,
      room: 208,
      framing: "preserve",
      pickedCount: 1,
      hasPrevious: false,
    }),
  ).toEqual({ kind: "keep" });
});

test("a detached canvas remount keeps the tracked comparison viewport instead of an old 125% jump", async () => {
  const { rememberViewport, savedViewport, storyViewportAction, trackViewport } =
    await viewportModule();

  const scope = { root: "/ws/detached", itemId: "item-1", created: "c1" };
  rememberViewport(scope, { x: 0, y: 0, zoom: 1.25 });
  trackViewport(scope, { x: 12, y: 34, zoom: 0.61 });

  const viewport = savedViewport(scope);

  expect(viewport).toEqual({ x: 12, y: 34, zoom: 0.61 });

  if (viewport === undefined) throw new Error("The tracked viewport was not saved.");

  expect(
    storyViewportAction({
      mode: "asking",
      rect,
      viewport,
      pane,
      room: 178,
      framing: "stay",
      pickedCount: 1,
      hasPrevious: false,
    }),
  ).toEqual({ kind: "keep" });
});

test("editing mode still frames the edited cut up to 1.45 zoom", async () => {
  const { storyViewportAction } = await viewportModule();

  const decision = storyViewportAction({
    mode: "editing",
    rect: { x: 0, y: 0, width: 266, height: 312 },
    viewport: { x: 0, y: 0, zoom: 0.6 },
    pane,
    room: 178,
    framing: "stay",
    pickedCount: 0,
    hasPrevious: true,
  });

  expect(decision.kind).toBe("frame");

  if (decision.kind === "frame") expect(decision.viewport.zoom).toBeCloseTo(1.45);
});

test("a short pane caps jump padding so the framed cut stays inside it", async () => {
  const { storyViewportAction } = await viewportModule();
  const short = { width: 960, height: 180 };

  const decision = storyViewportAction({
    mode: "asking",
    rect,
    viewport: { x: 0, y: 0, zoom: 0.32 },
    pane: short,
    room: 214,
    framing: "jump",
    pickedCount: 1,
    hasPrevious: false,
  });

  expect(decision.kind).toBe("frame");

  if (decision.kind !== "frame") return;

  const top = decision.viewport.y + rect.y * decision.viewport.zoom;
  const bottom = top + rect.height * decision.viewport.zoom;

  expect(top).toBeGreaterThanOrEqual(0);
  expect(bottom).toBeLessThanOrEqual(short.height);
});
