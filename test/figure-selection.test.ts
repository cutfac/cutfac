import { expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { createActor } from "xstate";

import { canvasLookup } from "../src/core/canvasLayout.ts";
import type { CutFigure } from "../src/core/cutFigure.ts";
import type { PlanningCanvas } from "../src/core/planningCanvas.ts";
import {
  clampPromptPlacement,
  figurePromptPlacement,
  panningPromptPlacement,
  type PromptRect,
} from "../web/src/components/editor/figure-prompt-place.ts";
import type { usePlanning } from "../web/src/components/editor/planning-context.ts";
import { BOTTOM_TOOLBAR_CLEARANCE } from "../web/src/lib/canvas-viewport.ts";
import { storyMachine } from "../web/src/lib/story-machine.ts";
import { followShots, type Concept, type StoryTarget } from "../web/src/lib/storyboard.ts";
import { shotOf } from "./adoptionFixtures.ts";
import { installFakeWindow } from "./canvasWindowDom.ts";

installFakeWindow();

const noop = () => {};

type PlanningValue = NonNullable<ReturnType<typeof usePlanning>>;

const region = { x: 0.1, y: 0.1, w: 0.4, h: 0.4 };

const overlapsRange = (top: number, height: number, start: number, end: number) =>
  top < end && top + height > start;

const cut = { selected: [1] as const, shotIds: ["s1"], region };

const rect = (id: string): CutFigure => ({ id, kind: "rect", x: 0.1, y: 0.1, w: 0.3, h: 0.3 });

test("selected figures keep their own prompt, whatever order they were picked in", () => {
  const actor = createActor(storyMachine).start();
  const context = () => actor.getSnapshot().context;

  try {
    actor.send({ type: "select", items: ["note"] });
    actor.send({ type: "select", target: { ...cut, figures: ["a", "b"] }, items: [] });
    expect(context().items).toEqual([]);
    actor.send({ type: "write", text: "Make these red" });
    actor.send({ type: "select", target: cut, items: [] });
    expect(context().text).toBe("");
    actor.send({ type: "select", target: { ...cut, figures: ["b", "a"] }, items: [] });
    expect(context().text).toBe("Make these red");
  } finally {
    actor.stop();
  }
});

test("a figure prompt that cannot pan stays inside the pane: below, else above, else pinned", () => {
  const pane = { paneHeight: 600, barHeight: 32, promptHeight: 48, gap: 10 };

  const place = (selectionTop: number, selectionBottom: number) =>
    figurePromptPlacement({ ...pane, selectionTop, selectionBottom });

  expect(place(200, 300)).toEqual({ barTop: 158, promptTop: 310 });
  expect(place(460, 580)).toEqual({ barTop: 360, promptTop: 402 });
  expect(place(20, 580)).toEqual({ barTop: 510, promptTop: 552 });
});

const promptPane = {
  paneHeight: 600,
  barHeight: 32,
  promptHeight: 48,
  gap: 10,
  left: 100,
  barWidth: 120,
  promptWidth: 300,
};

const placePrompt = (
  selectionTop: number,
  selectionBottom: number,
  occluders: readonly PromptRect[],
  aboveBlocked = false,
) =>
  figurePromptPlacement({
    ...promptPane,
    selectionTop,
    selectionBottom,
    occluders,
    aboveBlocked,
  });

test("a figure prompt stays below its selection when that side is clear", () => {
  expect(placePrompt(200, 300, [])).toEqual({ barTop: 158, promptTop: 310 });
});

test("a figure prompt flips above when a neighbor overlaps the side below", () => {
  const below = { left: 100, top: 320, right: 400, bottom: 360 };

  expect(placePrompt(200, 300, [below])).toEqual({ barTop: 100, promptTop: 142 });
});

test("a figure prompt picks the side with less overlap when both sides are blocked", () => {
  const belowLight = { left: 300, top: 330, right: 320, bottom: 350 };
  const aboveHeavy = { left: 100, top: 90, right: 260, bottom: 130 };

  expect(placePrompt(200, 300, [belowLight, aboveHeavy])).toEqual({
    barTop: 310,
    promptTop: 352,
  });

  const belowHeavy = { left: 100, top: 300, right: 400, bottom: 380 };
  const aboveLight = { left: 100, top: 90, right: 120, bottom: 110 };

  expect(placePrompt(200, 300, [belowHeavy, aboveLight])).toEqual({
    barTop: 100,
    promptTop: 142,
  });
});

test("a figure prompt stacks its bar below the selection when the way above is blocked", () => {
  const above = { left: 100, top: 100, right: 400, bottom: 140 };

  expect(placePrompt(200, 300, [above], true)).toEqual({ barTop: 310, promptTop: 352 });
});

test("a figure prompt with no room on either side pins inside the pane, keeping the bar in view", () => {
  expect(placePrompt(20, 580, [])).toEqual({ barTop: 510, promptTop: 552 });
});

test("a prompt near the bottom keeps clear of the bottom toolbar in every placement", () => {
  const space = {
    ...promptPane,
    bottomInset: BOTTOM_TOOLBAR_CLEARANCE,
    selectionTop: 560,
    selectionBottom: 570,
    occluders: [],
  };

  const usable = space.paneHeight - BOTTOM_TOOLBAR_CLEARANCE;

  const fits = ({ barTop, promptTop }: { barTop: number; promptTop: number }) => {
    expect(barTop + space.barHeight).toBeLessThanOrEqual(usable);
    expect(promptTop + space.promptHeight).toBeLessThanOrEqual(usable);
  };

  fits(figurePromptPlacement(space));

  const panning = panningPromptPlacement(space);
  fits({ barTop: panning.barTop - panning.panBy, promptTop: panning.promptTop - panning.panBy });
  fits(clampPromptPlacement(panning, space));

  const tight = { ...space, selectionTop: 20, selectionBottom: 640 };
  expect(panningPromptPlacement(tight)).toEqual({ barTop: 438, promptTop: 480, panBy: 0 });
});

test("a figure prompt with little room above stacks below instead of covering the selection", () => {
  const placed = figurePromptPlacement({
    paneHeight: 600,
    barHeight: 32,
    promptHeight: 48,
    gap: 8,
    selectionTop: 44,
    selectionBottom: 144,
    left: 100,
    barWidth: 160,
    promptWidth: 320,
    occluders: [],
  });

  expect(placed).toEqual({ barTop: 152, promptTop: 192 });
  expect(placed.barTop).toBeGreaterThanOrEqual(144);
  expect(placed.promptTop).toBeGreaterThanOrEqual(144);
});

test("a figure prompt stacks its bar below when a neighbor covers the bar above", () => {
  const aboveBar = { left: 100, top: 160, right: 220, bottom: 190 };

  expect(placePrompt(200, 300, [aboveBar])).toEqual({ barTop: 310, promptTop: 352 });
});

test("a figure prompt keeps the nonnegative split arrangement when stacked-below overflows", () => {
  const placed = figurePromptPlacement({
    paneHeight: 600,
    selectionTop: 44,
    selectionBottom: 520,
    gap: 8,
    barHeight: 32,
    promptHeight: 48,
    left: 100,
    barWidth: 160,
    promptWidth: 320,
    occluders: [],
  });

  expect(placed).toEqual({ barTop: 4, promptTop: 528 });
  expect(overlapsRange(placed.barTop, 32, 44, 520)).toBe(false);
  expect(overlapsRange(placed.promptTop, 48, 44, 520)).toBe(false);
});

test("a figure prompt stacks below when a narrow neighbor only overlaps its split prompt", () => {
  const neighbor = { left: 250, top: 315, right: 270, bottom: 340 };

  expect(placePrompt(200, 300, [neighbor])).toEqual({ barTop: 310, promptTop: 352 });
});

test("a non-figure prompt avoids a nearby figure beneath its split placement", () => {
  const figure = { left: 250, top: 315, right: 270, bottom: 340 };

  expect(
    panningPromptPlacement({
      ...promptPane,
      selectionTop: 200,
      selectionBottom: 300,
      occluders: [figure],
    }),
  ).toEqual({ barTop: 310, promptTop: 352, panBy: 0 });

  expect(
    panningPromptPlacement({
      ...promptPane,
      selectionTop: 460,
      selectionBottom: 580,
      occluders: [],
    }),
  ).toEqual({ barTop: 418, promptTop: 590, panBy: 38 });
});

test("a tiny arrow blocking the upper bar does not veto a much clearer split placement", () => {
  const tiny = { left: 100, top: 165, right: 110, bottom: 175 };
  const belowBlocker = { left: 100, top: 365, right: 400, bottom: 400 };
  const aboveBlocker = { left: 300, top: 142, right: 400, bottom: 190 };

  expect(placePrompt(200, 300, [tiny, belowBlocker, aboveBlocker], true)).toEqual({
    barTop: 158,
    promptTop: 310,
  });
});

test("a clipped panning placement loses to one that fits completely after panning", () => {
  expect(
    panningPromptPlacement({
      paneHeight: 600,
      gap: 8,
      barHeight: 32,
      promptHeight: 48,
      selectionTop: 120,
      selectionBottom: 656,
      left: 100,
      barWidth: 120,
      promptWidth: 300,
      occluders: [],
    }),
  ).toEqual({ barTop: 24, promptTop: 64, panBy: 0 });
});

test("a panning prompt with no fully visible arrangement pins inside the pane", () => {
  const placed = panningPromptPlacement({
    paneHeight: 600,
    gap: 8,
    barHeight: 32,
    promptHeight: 48,
    selectionTop: 20,
    selectionBottom: 640,
    left: 100,
    barWidth: 120,
    promptWidth: 300,
    occluders: [],
  });

  expect(placed).toEqual({ barTop: 512, promptTop: 552, panBy: 0 });
  expect(placed.barTop).toBeGreaterThanOrEqual(0);
  expect(placed.promptTop + 48).toBeLessThanOrEqual(600);
});

const figureCanvas: PlanningCanvas = {
  items: [
    { id: "shape", kind: "rect", x: 0, y: 0, w: 10, h: 10 },
    { id: "note", kind: "note", x: 0, y: 0, text: "note" },
    { id: "row", kind: "row", x: 0, y: 0, version: "v1" },
  ],
};

test("the figure style panel and shortcuts follow the real CanvasTools selection", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { PlanningContext } = await import("../web/src/components/editor/planning-context.ts");
  const figureModule = await import("../web/src/components/editor/figures/figure-commands.ts");
  const toolsModule = await import("../web/src/components/editor/figures/figure-tools.ts");
  const shortcuts = await import("../web/src/components/editor/use-canvas-shortcuts.ts");
  const canvasCommands = await import("../web/src/lib/canvas-commands.ts");
  const filmRow = await import("../web/src/components/editor/film-row-button.tsx");
  const navigation = await import("../web/src/components/editor/story-navigation.tsx");
  const voice = await import("../web/src/components/editor/story-voice.tsx");
  const interaction = await import("../web/src/components/editor/story-interaction.tsx");
  const menus = await import("../web/src/components/ui/dropdown-menu.tsx");
  const versions = await import("../web/src/components/editor/planning-version-menu.tsx");
  const help = await import("../web/src/components/editor/canvas-shortcut-help.tsx");
  const i18n = await import("../web/src/i18n/index.ts");
  const { en } = await import("../web/src/i18n/en.tsx");

  const cutPlan: Concept = {
    title: "Board",
    why: "Why",
    shots: [{ ...shotOf("s1", 1), figures: [rect("cutShape")] }],
  };

  let actor = createActor(storyMachine).start();

  const editFor = (selection: StoryTarget | undefined, items: readonly string[]) =>
    figureModule.figureCommands({
      items: figureCanvas.items,
      selection: { target: selection, items },
      plan: selection?.figures !== undefined ? cutPlan : undefined,
      locked: false,
      layoutLocked: false,
      lookup: canvasLookup(figureCanvas.items),
      visible: () => ({ x: 0, y: 0, w: 500, h: 500 }),
      notify: noop,
      select: noop,
      commitCanvas: async () => true,
      updateShot: () => false,
    });

  const restoreSpies: Array<() => void> = [];

  const keep = <T extends { mockRestore(): void }>(mock: T) => {
    restoreSpies.push(() => mock.mockRestore());

    return mock;
  };

  keep(spyOn(i18n, "useMessages")).mockReturnValue(en);

  keep(spyOn(toolsModule, "useFigureTools")).mockReturnValue(toolsModule.figureTools.get());

  keep(spyOn(interaction, "useStoryInteraction")).mockImplementation(() => ({
    state: actor.getSnapshot(),
    dispatch: actor.send,
  }));

  keep(spyOn(filmRow, "useDeriveFilmRow")).mockReturnValue({
    disabled: false,
    title: "",
    spinner: false,
    deriveRow: async () => {},
  });

  // SAFETY: CanvasTools spreads the zoom commands into its command list without rendering them.
  keep(spyOn(navigation, "useCanvasZoom")).mockReturnValue(
    {} as ReturnType<typeof navigation.useCanvasZoom>,
  );

  keep(spyOn(navigation, "ZoomMenu")).mockImplementation(() => createElement("span"));

  keep(spyOn(voice, "useStoryVoice")).mockReturnValue({
    enabled: false,
    disabled: true,
    label: "",
    toggle: noop,
  });

  keep(spyOn(menus, "DropdownMenu")).mockImplementation(() => createElement("span"));

  keep(spyOn(menus, "DropdownMenuTrigger")).mockImplementation(() => createElement("span"));

  keep(spyOn(menus, "DropdownMenuItem")).mockImplementation(() => createElement("span"));

  keep(spyOn(versions, "CanvasMenuContent")).mockImplementation(() => createElement("span"));

  keep(spyOn(help, "CanvasShortcutHelp")).mockImplementation(() => createElement("span"));

  const seenActions: Array<Parameters<typeof shortcuts.useCanvasShortcuts>[0]> = [];
  const seenCommands: Array<Parameters<typeof canvasCommands.useCanvasCommands>[1]> = [];

  keep(spyOn(shortcuts, "useFigureCommands")).mockImplementation(() => {
    const { selection, items } = actor.getSnapshot().context;

    return editFor(selection, items);
  });

  keep(spyOn(shortcuts, "useCanvasShortcuts")).mockImplementation((next) => {
    seenActions.push(next);
  });

  keep(spyOn(canvasCommands, "useCanvasCommands")).mockImplementation((_, next) => {
    seenCommands.push(next);
  });

  const { CanvasTools } = await import("../web/src/components/editor/canvas-tools.tsx");

  // SAFETY: CanvasTools and the figure hooks read only the planning history, item and canvas.
  const planning = {
    item: {},
    canvas: figureCanvas,
    history: { undo: noop, redo: noop, canUndo: false, canRedo: false },
  } as PlanningValue;

  const props = {
    add: { references: [], addNote: noop, addReference: noop },
    bounds: { x: 0, y: 0, width: 0, height: 0 },
    beats: [],
    valid: true,
    blocked: false,
    locked: false,
    layoutLocked: false,
    pan: false,
    onSpacePan: noop,
    styleFrames: noop,
    openLocal: noop,
  };

  try {
    const show = (selection: StoryTarget | undefined, items: readonly string[]) => {
      actor.stop();
      actor = createActor(storyMachine).start();
      actor.send(
        selection === undefined
          ? { type: "select", items: [...items] }
          : { type: "select", target: selection, items: [...items] },
      );
      seenActions.length = 0;
      seenCommands.length = 0;

      const markup = renderToStaticMarkup(
        createElement(PlanningContext, { value: planning }, createElement(CanvasTools, props)),
      );

      const actions = seenActions.at(-1);
      const forward = seenCommands.at(-1)?.find((command) => command.id === "bringForward");

      return {
        stylePanel: markup.includes("data-figure-style"),
        stroke: actions?.stroke.disabled === true,
        fill: actions?.fill.disabled === true,
        forward: forward?.disabled === true,
      };
    };

    expect(show(undefined, ["shape"])).toEqual({
      stylePanel: true,
      stroke: false,
      fill: false,
      forward: false,
    });

    expect(show({ selected: [1], figures: ["cutShape"] }, [])).toEqual({
      stylePanel: true,
      stroke: false,
      fill: false,
      forward: false,
    });

    expect(show(undefined, ["note", "shape"])).toEqual({
      stylePanel: false,
      stroke: true,
      fill: true,
      forward: false,
    });

    expect(show(undefined, ["row", "shape"])).toEqual({
      stylePanel: false,
      stroke: true,
      fill: true,
      forward: false,
    });

    expect(show({ selected: [1], figures: ["cutShape"] }, ["shape"])).toEqual({
      stylePanel: false,
      stroke: true,
      fill: true,
      forward: true,
    });
  } finally {
    actor.stop();

    for (const restore of restoreSpies) restore();
  }
});

test("selected figures follow their cut and keep only those it still holds", () => {
  const target = { ...cut, figures: ["a", "b"] as const };
  const moved = [shotOf("s0", 1), { ...shotOf("s1", 1), figures: [rect("b")] }];
  const followed = Option.getOrThrow(followShots(moved, target));

  expect([followed.selected, followed.figures]).toEqual([[2], ["b"]]);
  expect(Option.getOrThrow(followShots([shotOf("s1", 1)], target)).figures).toBeUndefined();
});
