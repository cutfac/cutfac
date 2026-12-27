import { expect, jest, mock, spyOn, test } from "bun:test";

import { Schema } from "effect";
import { act, createElement, createRef, useImperativeHandle } from "react";

import { sceneId } from "../src/core/sceneSchema.ts";
import { Feedback, WorkspaceConfig } from "../src/core/schema.ts";
import type { ControlState, CutfacDesktop } from "../web/src/desktop.ts";
import { projectControlState } from "../web/src/lib/desktop-control-state.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import { buildExternalHandoffPrompt } from "../web/src/lib/external-handoff.ts";
import { pointerOf } from "../web/src/lib/item-pointer.ts";
import type { StorySend } from "../web/src/lib/story-machine.ts";
import { board, type FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";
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

const box = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };

const region = { ...box, at: 3 };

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
  session.set("target", { region });
  expect(snapshot().selection).toEqual({
    range: { from: 3, until: 3 },
    pointers: [{ time: 3, region: box }],
  });
  session.set("target", { ...target, end: 0 });
  expect(snapshot().selection).toEqual({ range: { from: 1, until: 1 }, pointers: [{ time: 1 }] });
  session.set("target", { ...target, lost: true });
  expect(snapshot().selection).toBeNull();

  const ids = ["id-0", ...Array.from({ length: 255 }, (_, i) => `id-${i + 1}`)] as const;
  session.set("storySelection", {
    cuts: ["", " ", "\ncut", "x".repeat(257), "a", "b", "a"],
    items: ["id-0", ...ids, "overflow"],
  });
  expect(snapshot().selection).toEqual({ cuts: ["a", "b"], items: ids });
});

test("control pointers keep the active selection first and bound distinct, valid references", () => {
  const session = editor(new EditorSessions(), "clip");
  const snapshot = () => projectControlState({ ...focus, session }).selection;
  session.set("target", { region: { ...region, x: 0.9 } });
  expect(snapshot()?.pointers).toBeUndefined();
  session.set("media", "../outside");
  session.set("target", { start: 2, region: { ...region, h: 0 } });
  expect(snapshot()?.pointers).toEqual([{ time: 2 }]);

  session.set("media", "film.mp4");
  session.set("target", { start: 2, end: 5, region });
  const part = { key: "sample", revision: "r", timecode: 2, end: 5, region };
  session.set("pointers", [
    { token: "same", pointer: { ...pointerOf({ id: "film.mp4" }), part } },
    { token: "bad", pointer: pointerOf({ id: "../hidden" }) },
    {
      token: "point",
      pointer: { ...pointerOf({ id: "still" }), part: { ...part, timecode: NaN } },
    },
    ...Array.from({ length: 20 }, (_, i) => ({
      token: String(i),
      pointer: pointerOf({ id: `video-${i}` }),
    })),
  ]);
  expect(snapshot()?.pointers).toEqual([
    { time: 2, end: 5, media: "film.mp4", region: box },
    { time: 3, end: 5, media: "still", region: box },
    ...Array.from({ length: 14 }, (_, i) => ({ time: 0, media: `video-${i}` })),
  ]);
  expect(projectControlState({ ...focus, focusedItem: "other", session }).selection).toBeNull();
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
      pointers: [{ time: 1, end: 4 }],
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
    pointers: [{ time: 1, end: 4 }],
    cuts: ["first", "door"],
  });
  session.set("storySelection", { cuts: ["door", "last"], items: ["note"] });
  expect(reports.at(-1)?.selection).toEqual({
    range: { from: 1, until: 4 },
    pointers: [{ time: 1, end: 4 }],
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

test("the bridge reports media and staged pointer changes without draft or frame data", async () => {
  await using view = await mount();
  const session = editor(view.sessions, "clip");
  const other = view.sessions.open("other");
  await view.focus("clip");
  const selection = () => view.reports.at(-1)?.selection;
  session.set("target", { start: 1, end: 4, region });
  session.set("media", "final.mp4");
  const active = { time: 1, end: 4, media: "final.mp4", region: box };
  expect(selection()?.pointers).toEqual([active]);

  const pointer = {
    ...pointerOf({ id: "trailer", created: "2026-12-02" }),
    part: { key: "frame-key", frame: "upload-token", revision: "r1", timecode: 2, end: 6, region },
  };

  const draft = [{ token: "draft-token", pointer }];
  const count = view.reports.length;
  other.set("pointers", draft);
  expect(view.reports).toHaveLength(count);
  session.set("pointers", draft);
  const staged = { time: 2, end: 6, region: box, media: "trailer" };
  expect(selection()?.pointers).toEqual([active, staged]);
  session.set("target", { ...target, lost: true });
  expect(selection()).toEqual({ pointers: [staged] });
  session.set("pointers", []);
  expect(selection()).toBeNull();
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

test("the handoff identifies the saved selection and MCP workflow without exposing staged frames", () => {
  const prompt = buildExternalHandoffPrompt({
    itemId: "reel",
    feedbackId: "edit-17",
    note: "  Match this transition  ",
    target: { start: 1.5, end: 4, region },
    pointers: [
      {
        ...pointerOf({ id: "trailer" }),
        part: { key: "private-key", revision: "r1", frame: "upload-token" },
      },
      pointerOf({ id: "opener" }),
    ],
  });

  expect(prompt).toContain("reel");
  expect(prompt).toContain("edit-17");
  expect(prompt).toContain("Match this transition");
  expect(prompt).toMatch(/1\.5s.*4s/);
  expect(prompt).toMatch(/3s.*0\.1.*0\.2.*0\.3.*0\.4/);
  expect(prompt).toMatch(/2.*trailer.*opener/);
  expect(prompt).not.toMatch(/private-key|upload-token|undefined/);
  expect(prompt).toMatch(/get_app_state.*list_open_feedback.*resolve_feedback/s);
});

function elements(node: FakeElement): FakeElement[] {
  return [node, ...node.children.flatMap(elements)];
}

test("handing off saves the pointed draft without a run and copies only the selectable prompt", async () => {
  const { composerNode } = await import("./editorDragSupport.ts");
  const { api } = await import("../web/src/api.ts");
  const { messages } = await import("../web/src/i18n/index.ts");
  const file = { path: "references/logo.png", name: "logo.png", dir: false, size: 10, mtime: 1 };
  const item = { ...episode("travel-reel"), references: [file] };
  const body = "Fade in the logo";
  const feedback = Schema.decodeSync(Feedback)({ id: "edit-42", body, at: "2026-12-02" });
  const earlier = { ...feedback, id: "edit-10", at: "2026-12-01" };

  using post = spyOn(api, "requestEdit").mockResolvedValue({
    item: { ...item, doc: { ...item.doc, feedback: [feedback, earlier] } },
    feedbackId: feedback.id,
    sent: "queue",
    warnings: [],
  });

  using normalPrompt = spyOn(api, "editPrompt").mockResolvedValue({ prompt: "ordinary prompt" });
  const writeText = mock(async (_text: string) => {});
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const view = await board(item);
  const host = main.document.body.children.at(-1)!;

  const button = (label: string) => {
    const found = elements(host).find(
      (el) =>
        el.localName === "button" && (el.getAttribute("aria-label") ?? el.textContent) === label,
    );

    if (!found) throw new Error(`Missing ${label} in ${host.textContent}`);

    return found;
  };

  const click = (label: string) =>
    act(async () => {
      const event = new Event("click", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "target", { value: button(label) });
      host.dispatchEvent(event);
    });

  try {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const pointer = pointerOf({ id: "trailer" });
    view.session.set("pointers", [{ token: "private-token", pointer }]);
    view.session.set("versions", 2);
    const clear = mock(() => {});
    const onClearTarget = mock(() => {});
    await view.render(
      await composerNode({
        item,
        agent: "claude",
        target: { start: 1.5, end: 4, region },
        onClearTarget,
        files: { paths: [file.path], uploading: 0, add() {}, attach() {}, detach() {}, clear },
      }),
    );
    const t = messages().composer.handoff;
    expect(button(t.button).hasAttribute("disabled")).toBeTrue();
    await act(() => view.session.set("message", ` ${body} `));
    expect(button(t.button).hasAttribute("disabled")).toBeFalse();
    await click(t.button);
    expect(post.mock.calls[0]?.[1]).toMatchObject({
      agent: "queue",
      delivery: "queue",
      body,
      timecode: 1.5,
      end: 4,
      region,
      attachments: [file.path],
      pointers: [pointer],
      variants: 2,
    });
    expect(normalPrompt).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledTimes(1);
    const prompt = writeText.mock.calls[0]![0];

    for (const part of [item.id, feedback.id, "#2", body, "1.5s", "trailer"])
      expect(prompt).toContain(part);
    expect(prompt).not.toContain("private-token");
    expect(view.session.get("message")).toBe("");
    expect(view.session.get("pointers")).toEqual([]);
    expect(view.session.get("versions")).toBe(1);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(onClearTarget).toHaveBeenCalledTimes(1);
    const selectable = elements(host).find((node) => node.textContent === prompt);
    expect(selectable?.getAttribute("class")).toContain("select-text");
    expect(
      elements(host)
        .map((node) => node.getAttribute("class"))
        .join(" "),
    ).not.toMatch(/\bcursor-(?:hand|pointer)\b/);
    await click(t.copy);
    expect(writeText.mock.calls).toEqual([[prompt], [prompt]]);
    await click(t.dismiss);
    expect(host.textContent).not.toContain(prompt);
  } finally {
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
    await view.unmount();
  }
});
