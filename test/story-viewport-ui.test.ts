import { expect, mock, spyOn, test } from "bun:test";

import type { useReactFlow, Viewport, ViewportStore } from "@xyflow/react";
import { act, createElement, createRef, useImperativeHandle } from "react";

import type { BoardPage } from "../web/src/components/editor/creative-page.ts";
import type { usePlanning } from "../web/src/components/editor/planning-context.ts";
import type { useStoryInteraction } from "../web/src/components/editor/story-interaction.tsx";
import type { ShotNode } from "../web/src/components/editor/story-shot.tsx";
import type { EditorSession } from "../web/src/lib/editor-session.ts";
import { shotOf } from "./adoptionFixtures.ts";
import { board, FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";
import { page } from "./canvasWindowPlanning.ts";
import { plan } from "./cutFixtures.ts";
import { episode } from "./editorTabsSupport.ts";

installFakeWindow();

const viewportModule = () => import("../web/src/components/editor/story-viewport.ts");

type Interaction = ReturnType<typeof useStoryInteraction>;

type Planning = NonNullable<ReturnType<typeof usePlanning>>;

type PlanningFields = Pick<Planning, "page" | "canvas" | "item">;

const frames = new Map<number, () => void>();

const viewportBounds = { x: 0, y: 0, width: 1000, height: 600 };

let nextFrame = 0;

let nextStory = 0;

const noop = () => {};

class MeasuringResizeObserver {
  constructor(private readonly measure: ResizeObserverCallback) {}
  observe() {
    this.measure([], this);
  }
  unobserve() {}
  disconnect() {}
}

function shotNode(shot: ShotNode["data"]["shot"], number: number): ShotNode {
  return {
    id: `shot:${shot.id ?? number}`,
    type: "shot",
    position: { x: 0, y: 0 },
    data: {
      number,
      shot,
      start: 0,
      end: 1,
      next: false,
      active: false,
      changed: false,
      editing: false,
      locked: false,
      canDrag: false,
      only: false,
      region: undefined,
      selectedFigures: undefined,
      choose: noop,
      edit: noop,
      inspect: noop,
      forget: noop,
      update: noop,
      insert: noop,
      remove: async () => {},
    },
  };
}

function installFrames() {
  frames.clear();
  nextFrame = 0;
  Object.assign(main, {
    requestAnimationFrame: (run: () => void) => {
      nextFrame += 1;
      frames.set(nextFrame, run);

      return nextFrame;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  });
}

async function flushFrames() {
  for (let round = 0; round < 20; round += 1) {
    let ran = false;

    await act(async () => {
      await Promise.resolve();
      const pending = [...frames.values()];

      frames.clear();

      for (const run of pending) {
        run();
        ran = true;
      }
    });

    if (!ran && frames.size === 0) return;
  }
}

function fakeFlow(initial: Viewport) {
  let current = initial;
  const calls: Viewport[] = [];

  const setViewport = mock((next: Viewport) => {
    current = next;
    calls.push(next);

    return Promise.resolve(true);
  });

  // SAFETY: the mounted hooks call only these React Flow helpers and read viewportInitialized.
  const flow = {
    getViewport: () => current,
    getNodesBounds: (nodes: string[]) =>
      nodes.length === 0
        ? { x: 0, y: 0, width: 0, height: 0 }
        : { x: 100, y: 100, width: 266 * nodes.length, height: 312 },
    setViewport: (next: Viewport) => setViewport(next),
    fitView: async (): Promise<boolean> => true,
    viewportInitialized: true,
  } as ReturnType<typeof useReactFlow>;

  return {
    flow,
    calls,
    current: () => current,
    setCurrent: (next: Viewport) => {
      current = next;
    },
  };
}

const barRect = { x: 0, y: 0, top: 0, left: 0, right: 120, bottom: 32, width: 120, height: 32 };

const proto = FakeElement.prototype;

const defineFake = (key: string, descriptor: PropertyDescriptor) =>
  Object.defineProperty(proto, key, descriptor);

function restoreFake(key: string, descriptor: PropertyDescriptor | undefined) {
  if (descriptor) Object.defineProperty(proto, key, descriptor);
  else Reflect.deleteProperty(proto, key);
}

function patchPromptDom() {
  const originalRect = proto.getBoundingClientRect;
  const originalOffset = Object.getOwnPropertyDescriptor(proto, "offsetHeight");
  const originalValue = Object.getOwnPropertyDescriptor(proto, "value");
  const originalSelection = Object.getOwnPropertyDescriptor(proto, "setSelectionRange");
  const originalObserver = globalThis.ResizeObserver;

  proto.getBoundingClientRect = () => barRect;
  defineFake("offsetHeight", { configurable: true, get: () => 48 });
  defineFake("value", { configurable: true, get: () => "", set: noop });
  defineFake("setSelectionRange", { configurable: true, value: noop });
  globalThis.ResizeObserver = MeasuringResizeObserver;

  return () => {
    proto.getBoundingClientRect = originalRect;
    restoreFake("offsetHeight", originalOffset);
    restoreFake("value", originalValue);
    restoreFake("setSelectionRange", originalSelection);
    globalThis.ResizeObserver = originalObserver;
  };
}

async function openStory(options: {
  readonly page: BoardPage;
  readonly viewport?: Viewport;
  readonly prepare?: (session: EditorSession) => void;
  readonly prompt?: boolean;
}) {
  installFrames();
  const xyflow = await import("@xyflow/react");
  const initialViewport = options.viewport ?? { x: 0, y: 0, zoom: 0.32 };
  const live = fakeFlow(initialViewport);
  let active = live;
  const reactFlow = spyOn(xyflow, "useReactFlow");

  reactFlow.mockReturnValue(live.flow);

  function viewportStore(): ViewportStore;
  function viewportStore<StateSlice>(selector: (state: ViewportStore) => StateSlice): StateSlice;
  function viewportStore<StateSlice>(
    selector?: (state: ViewportStore) => StateSlice,
  ): StateSlice | ViewportStore {
    const current = active.current();

    const state: ViewportStore = {
      paneDragging: false,
      width: 960,
      height: 780,
      transform: [current.x, current.y, current.zoom],
    };

    return selector === undefined ? state : selector(state);
  }

  const viewportStoreSpy = spyOn(xyflow, "useViewportStore");
  const nodesSpy = spyOn(xyflow, "useNodes");
  const restorePrompt = options.prompt ? patchPromptDom() : undefined;

  const selectionBar = options.prompt
    ? spyOn(await import("../web/src/components/editor/selection-bar.tsx"), "SelectionBar")
    : undefined;

  viewportStoreSpy.mockImplementation(viewportStore);
  nodesSpy.mockReturnValue([]);
  selectionBar?.mockReturnValue(null);

  const { StoryPrompt } = await import("../web/src/components/editor/story-prompt.tsx");

  const { StoryProvider, useStoryInteraction } =
    await import("../web/src/components/editor/story-interaction.tsx");

  const storyViewport = await viewportModule();
  const { PlanningContext } = await import("../web/src/components/editor/planning-context.ts");

  nextStory += 1;
  const item = episode(`story-viewport-ui-${nextStory}`);
  const view = await board(item);
  const scope = { root: "/ws/story-viewport-ui", itemId: item.id, created: item.doc.created };

  options.prepare?.(view.session);
  const interactionRef = createRef<Interaction>();
  const shotNodes = options.page.plan.shots.map((shot, i) => shotNode(shot, i + 1));
  const state = { show: true, opening: initialViewport };

  function Canvas() {
    const interaction = useStoryInteraction();

    useImperativeHandle(interactionRef, () => interaction, [interaction]);
    storyViewport.useSyncRememberedViewport(scope, state.opening);

    const bounds = storyViewport.useStoryViewport(
      shotNodes,
      [],
      [],
      viewportBounds,
      960,
      780,
      false,
    );

    if (!options.prompt) return null;

    return createElement(StoryPrompt, {
      state: interaction.state,
      dispatch: interaction.dispatch,
      submit: async () => true,
      attachments: [],
      bounds,
      agent: "claude",
      blocked: false,
      boxes: [],
    });
  }

  function Tree() {
    return createElement(StoryProvider, null, state.show ? createElement(Canvas) : null);
  }

  const value: PlanningFields = { page: options.page, canvas: { items: [] }, item };

  // SAFETY: this harness reads only page, canvas and item from the planning controller.
  const make = () =>
    createElement(PlanningContext, { value: value as Planning }, createElement(Tree));

  const render = async (show = true) => {
    state.show = show;
    await view.render(make());
    await flushFrames();
  };

  await render(true);

  const interaction = () => {
    if (interactionRef.current === null) throw new Error("No story interaction mounted.");

    return interactionRef.current;
  };

  return {
    calls: live.calls,
    interaction,
    scope,
    saved: () => storyViewport.savedViewport(scope),
    setLiveViewport: async (viewport: Viewport) => {
      live.setCurrent(viewport);
      await render(true);
    },
    remount: async (opening: Viewport) => {
      const fresh = fakeFlow(opening);

      active = fresh;
      reactFlow.mockReturnValue(fresh.flow);
      state.opening = opening;
      await render(true);

      return fresh.calls;
    },
    render,
    close: async () => {
      await view.unmount();
      reactFlow.mockRestore();
      viewportStoreSpy.mockRestore();
      nodesSpy.mockRestore();
      selectionBar?.mockRestore();
      restorePrompt?.();
      frames.clear();
    },
  };
}

test("a consumed story jump frames once and does not reframe a low-zoom remount synced through useSyncRememberedViewport", async () => {
  const story = await openStory({
    page,
    prepare: (session) => {
      session.set("storyJump", { version: page.key, target: { selected: [1] } });
    },
  });

  try {
    expect(story.calls.length).toBeGreaterThan(0);
    expect(story.calls.at(-1)?.zoom).toBeCloseTo(1.25);

    const low = { x: 12, y: 34, zoom: 0.45 };

    await story.setLiveViewport(low);
    expect(story.saved()).toEqual(low);

    const { canvasOpening } = await import("../web/src/lib/canvas-viewport.ts");
    const { rowNodeId } = await import("../web/src/components/editor/canvas-nodes.ts");

    const { openingViewport, savedViewport } =
      await import("../web/src/components/editor/story-viewport.ts");

    story.calls.length = 0;
    await story.render(false);

    const opening = canvasOpening({
      remembered: savedViewport(story.scope),
      focused: undefined,
      entry: rowNodeId("entry"),
    });

    const freshViewport = openingViewport({
      opening,
      pane: { width: 960, height: 780 },
      all: viewportBounds,
      nodes: [],
      focus: undefined,
      companion: undefined,
    });

    expect(freshViewport).toEqual(low);

    if (freshViewport === undefined) throw new Error("No opening viewport was remembered.");

    const remountCalls = await story.remount(freshViewport);

    expect(story.saved()).toEqual(low);
    expect(remountCalls).toHaveLength(0);
  } finally {
    await story.close();
  }
});

test("plain cut clicks and shift clicks at low zoom leave the viewport alone, prompt included", async () => {
  const two = { ...page, plan: plan("door", "window") };

  const story = await openStory({
    page: two,
    viewport: { x: 0, y: 600, zoom: 0.32 },
    prompt: true,
  });

  try {
    const interaction = story.interaction();

    await act(async () => {
      interaction.dispatch({ type: "select", target: { selected: [1] } });
    });
    await flushFrames();
    expect(story.calls).toHaveLength(0);

    await act(async () => {
      interaction.dispatch({ type: "select", target: { selected: [1, 2] } });
    });
    await flushFrames();
    expect(story.calls).toHaveLength(0);
  } finally {
    await story.close();
  }
});

test("an explicit jumpSelect frames an already-selected cut for style frames", async () => {
  const story = await openStory({ page, viewport: { x: 0, y: 0, zoom: 0.32 } });

  try {
    const interaction = story.interaction();

    await act(async () => {
      interaction.dispatch({ type: "select", target: { selected: [1] } });
    });
    await flushFrames();
    expect(story.calls).toHaveLength(0);

    await act(async () => {
      interaction.jumpSelect?.({
        type: "select",
        target: { selected: [1], styleFrames: true },
        items: [],
      });
    });
    await flushFrames();
    expect(story.calls.length).toBeGreaterThan(0);
    expect(story.calls.at(-1)?.zoom).toBeCloseTo(1.25);
  } finally {
    await story.close();
  }
});

test("an explicit jumpSelect frames a drawing cut for a figure retry", async () => {
  const figure = { id: "fig", kind: "rect" as const, x: 0.2, y: 0.2, w: 0.3, h: 0.3 };

  const figurePage: BoardPage = {
    ...page,
    plan: { title: "Door", why: "Open", shots: [{ ...shotOf("door", 1), figures: [figure] }] },
  };

  const story = await openStory({ page: figurePage, viewport: { x: 0, y: 0, zoom: 0.32 } });

  try {
    const interaction = story.interaction();

    await act(async () => {
      interaction.jumpSelect?.({
        type: "select",
        target: { selected: [1], shotIds: ["door"], figures: ["fig"] },
        items: [],
      });
    });
    await flushFrames();
    expect(story.calls.length).toBeGreaterThan(0);
    expect(story.calls.at(-1)?.zoom).toBeCloseTo(1.25);
  } finally {
    await story.close();
  }
});

test("a preserve story jump on cut 9 of a 9-cut row keeps companion framing, prompt included", async () => {
  const nine = { ...page, plan: plan("a", "b", "c", "d", "e", "f", "g", "h", "i") };

  const story = await openStory({
    page: nine,
    viewport: { x: 0, y: 600, zoom: 0.32 },
    prompt: true,
    prepare: (session) => {
      session.set("storyJump", {
        version: nine.key,
        target: { selected: [9] },
        preserveFraming: true,
      });
    },
  });

  try {
    expect(story.calls).toHaveLength(0);
  } finally {
    await story.close();
  }
});
