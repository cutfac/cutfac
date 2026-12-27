import { expect, jest, mock, spyOn, test } from "bun:test";

import { Schema } from "effect";
import { act, createElement, createRef, useImperativeHandle } from "react";

import { sceneId } from "../src/core/sceneSchema.ts";
import { WorkspaceConfig } from "../src/core/schema.ts";
import type { ControlState, CutfacDesktop } from "../web/src/desktop.ts";
import { projectControlState } from "../web/src/lib/desktop-control-state.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import type { StorySend } from "../web/src/lib/story-machine.ts";
import { board, installFakeWindow } from "./canvasWindowDom.ts";
import { controller, itemWith, page } from "./canvasWindowPlanning.ts";
import { editor, episode } from "./editorTabsSupport.ts";

installFakeWindow();

const workspace = {
  root: "/work",
  name: "Studio",
  config: Schema.decodeSync(WorkspaceConfig)({ name: "Studio" }),
  formats: [],
  openFeedback: 0,
};

const focus = { ...workspace, tabs: ["clip"], focusedItem: "clip" };

const target = {
  start: 1,
  end: 4,
  cut: {
    start: 1,
    end: 4,
    production: "film",
    shot: "first",
    number: 1,
    rest: [{ shot: "door", number: 2 }],
  },
};

test("the snapshot drops lost cuts, keeps point selections and bounds usable IDs in order", () => {
  const session = new EditorSessions().open("clip");
  const snapshot = () => projectControlState({ ...focus, session });
  const region = { x: 0, y: 0, w: 1, h: 1, at: 3 };
  session.set("target", { region });
  expect(snapshot().selection).toEqual({ range: { from: 3, until: 3 } });
  session.set("target", { ...target, end: 0 });
  expect(snapshot().selection).toEqual({ range: { from: 1, until: 1 } });
  session.set("target", { ...target, lost: true });
  expect(snapshot().selection).toBeNull();

  const ids = ["id-0", ...Array.from({ length: 255 }, (_, i) => `id-${i + 1}`)] as const;
  session.set("storySelection", {
    cuts: ["", " ", "\ncut", "x".repeat(257), "a", "b", "a"],
    items: ["id-0", ...ids, "overflow"],
  });
  expect(snapshot().selection).toEqual({ cuts: ["a", "b"], items: ids });
});

test("only the visible storyboard selection joins the timeline, including during a mark", async () => {
  const { StoryProvider, useStoryInteraction } =
    await import("../web/src/components/editor/story-interaction.tsx");

  const sender = createRef<StorySend>();

  function Probe() {
    const { dispatch } = useStoryInteraction();
    useImperativeHandle(sender, () => dispatch, [dispatch]);

    return null;
  }

  const item = { ...itemWith([page.feedback], page.book), id: "clip" };
  const story = createElement(StoryProvider, null, createElement(Probe));
  const { session, unmount } = await controller(page, item, false, false, story);
  const selection = () => projectControlState({ ...focus, session }).selection;
  const send = (event: Parameters<StorySend>[0]) => act(() => sender.current!(event));
  const pick = () => send({ type: "select", target: { selected: [1] }, items: ["note"] });

  try {
    await act(() => session.set("target", target));
    await pick();
    await send({ type: "mark" });
    expect(selection()).toEqual({
      range: { from: 1, until: 4 },
      cuts: ["first", "door"],
      items: ["note"],
    });
    await send({ type: "pan" });
    expect(selection()?.items).toBeUndefined();
    await act(() => session.set("target", {}));
    await pick();
    expect(selection()).toEqual({ cuts: ["door"], items: ["note"] });
  } finally {
    await unmount();
  }

  expect(selection()).toBeNull();
});

async function mount() {
  const original = { ...(await import("../web/src/desktop.ts")) };
  const { useDesktopControl } = await import("../web/src/components/desktop-control.tsx");
  const reports: ControlState[] = [];

  const headless = {
    onShow: () => () => {},
    reportState: (state) => reports.push(state),
  } satisfies Pick<NonNullable<CutfacDesktop["headless"]>, "onShow" | "reportState">;

  const host = await board(episode("clip"));
  const sessions = new EditorSessions(workspace.root);
  mock.module("../web/src/desktop.ts", () => ({ ...original, desktop: { headless } }));

  function Probe({ editing }: { editing: string | undefined }) {
    useDesktopControl(workspace, sessions, editing);

    return null;
  }

  return {
    sessions,
    reports,
    focus: (editing?: string) => host.render(createElement(Probe, { editing })),
    async [Symbol.asyncDispose]() {
      try {
        await host.unmount();
      } finally {
        sessions.dispose();
        mock.module("../web/src/desktop.ts", () => original);
      }
    },
  };
}

test("a late-opened scene reports seeks and selections immediately and stops when unfocused", async () => {
  await using view = await mount();
  const route = sceneId("clip", "12345678", 1);
  const { sessions, reports } = view;
  sessions.openInBackground(route);
  await view.focus(route);
  expect(reports).toMatchObject([{ focusedItem: "clip", playhead: null, selection: null }]);
  expect(sessions.peek(route)).toBeUndefined();
  const session = editor(sessions, "clip", route);
  const { player } = session;
  const detach = player.attachComposition(() => undefined);
  player.updateComposition(10, 1, 1 / 30);
  expect(reports.at(-1)?.playhead).toBe(0);
  player.seek(2.5);
  expect(reports.at(-1)?.playhead).toBe(2.5);
  session.set("target", target);
  expect(reports.at(-1)?.selection).toEqual({
    range: { from: 1, until: 4 },
    cuts: ["first", "door"],
  });
  session.set("storySelection", { cuts: ["door", "last"], items: ["note"] });
  expect(reports.at(-1)?.selection).toEqual({
    range: { from: 1, until: 4 },
    cuts: ["first", "door", "last"],
    items: ["note"],
  });
  const count = reports.length;
  session.set("target", { ...target });
  player.toggleMute();
  expect(reports).toHaveLength(count);
  await view.focus();
  expect(reports.at(-1)).toMatchObject({ focusedItem: null, playhead: null, selection: null });
  session.set("target", {});
  player.seek(5);
  detach();
  expect(reports).toHaveLength(count + 1);
});

test("playback reports the latest frame in batches but selection, tabs and pause flush at once", async () => {
  await using view = await mount();
  const { sessions, reports } = view;
  const session = editor(sessions, "clip");
  const { player } = session;
  const detach = player.attachComposition(() => undefined);
  player.updateComposition(10, 1, 1 / 30);
  await view.focus("clip");
  let now = 1000;
  let frame: FrameRequestCallback;
  using clock = spyOn(performance, "now");
  using raf = spyOn(globalThis, "requestAnimationFrame");
  clock.mockImplementation(() => now);
  raf.mockImplementation((next) => {
    frame = next;

    return 1;
  });

  function advance(ms: number) {
    now += ms;
    frame(now);
  }

  jest.useFakeTimers();

  try {
    player.play();
    advance(50);
    advance(100);
    expect(reports.map((report) => report.playhead)).toEqual([0]);
    jest.advanceTimersByTime(200);
    expect(reports.map((report) => report.playhead)).toEqual([0, 0.15]);
    advance(50);
    session.set("target", { start: 1 });
    expect(reports.at(-1)).toMatchObject({
      playhead: 0.2,
      selection: { range: { from: 1, until: 1 } },
    });
    advance(50);
    sessions.openInBackground("other");
    expect(reports.at(-1)).toMatchObject({ playhead: 0.25, tabs: ["clip", "other"] });
    advance(50);
    player.pause();
    expect(reports.at(-1)?.playhead).toBeCloseTo(0.3);
    jest.advanceTimersByTime(500);
    expect(reports).toHaveLength(5);
    player.play();
    advance(50);
    await view.focus("other");
    jest.advanceTimersByTime(500);
    expect(reports).toHaveLength(6);
    expect(reports.at(-1)).toMatchObject({ focusedItem: "other", playhead: null, selection: null });
  } finally {
    jest.useRealTimers();
    detach();
  }
});
