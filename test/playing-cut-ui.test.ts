import { describe, expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act, createElement } from "react";

import type { Feedback, ItemDetail } from "../web/src/api.ts";
import type { EditorSession } from "../web/src/lib/editor-session.ts";
import type { Player, PlayerState } from "../web/src/lib/player.ts";
import { request } from "./boardRequests.ts";
import { board, installFakeWindow, main } from "./canvasWindowDom.ts";
import { page } from "./canvasWindowPlanning.ts";
import { plan, scene, shot, video } from "./cutFixtures.ts";
import { episode } from "./editorTabsSupport.ts";
import { renderEnglish } from "./renderEnglish.ts";

installFakeWindow();

const noop = () => {};

const run = (action: () => void) => act(async () => action());

const playingCut = () => import("../web/src/lib/playing-cut.ts");

const ringWidth = (value: string) => Number(value.match(/\bring-(\d+)\b/)?.[1] ?? 0);

test("playback only marks the matching cut and leaves canvas framing and selection unchanged", async () => {
  const { buildCanvasNodes } = await import("../web/src/components/editor/canvas-nodes.ts");
  const { timeline } = await import("../web/src/lib/storyboard.ts");
  const shown = plan("a", "b");

  const build = (playingCutId?: string) =>
    buildCanvasNodes({
      canvas: page.book.canvas!,
      book: page.book,
      pageKey: page.key,
      playingCutId,
      plan: shown,
      shown,
      beats: timeline(shown.shots),
      editing: false,
      locked: false,
      blocked: false,
      pan: false,
      comparing: false,
      previewing: false,
      updated: false,
      compare: undefined,
      index: 0,
      selection: { selected: [1] },
      selectedItems: [],
      selectItem: noop,
      edit: undefined,
      choose: noop,
      cancel: noop,
      dispatch: noop,
      change: noop,
      refit: noop,
    });

  const geometry = ({ nodes }: ReturnType<typeof build>) =>
    nodes.map((node) => ({
      id: node.id,
      parent: node.parentId,
      position: node.position,
      width: node.width,
      height: node.height,
      measured: node.measured,
      active: node.type === "shot" ? node.data.active : node.data.selected,
    }));

  const idle = build();
  const playing = build("b");
  expect(playing.shots.map((node) => node.data.playing)).toEqual([false, true]);
  expect(
    playing.nodes.filter((node) => node.type === "row").map((node) => node.data.playingCutId),
  ).toEqual(["b"]);
  expect(geometry(playing)).toEqual(geometry(idle));
  expect(playing.active).toEqual(idle.active);
  expect(playing.boxes).toEqual(idle.boxes);
});

const film = video([scene("a"), scene("b")]);

const stateAt = (time: number, paused = false): PlayerState => ({
  time,
  duration: 2,
  settledSrc: undefined,
  paused,
  muted: false,
  ratio: undefined,
});

const playerFor = (time: number, paused: boolean, scrubbing = false) => ({
  getState: () => stateAt(time, paused),
  scrubbing,
});

function storageEvent(key: string, newValue: string | null = null) {
  return Object.assign(new Event("storage"), { key, newValue });
}

async function fakePlayer(time: number, paused = false) {
  const { Player } = await import("../web/src/lib/player.ts");
  const player = new Player();
  let state = stateAt(time, paused);
  const listeners = new Set<() => void>();

  player.getState = () => state;
  player.subscribe = (listener) => {
    listeners.add(listener);

    return () => listeners.delete(listener);
  };

  Object.defineProperty(player, "scrubbing", { get: () => false });

  return {
    player,
    notify(next: PlayerState) {
      state = next;

      for (const listener of listeners) listener();
    },
  };
}

const production: Feedback = request("production", 1, {
  media: film.output,
  creative: { kind: "produce", plan: plan("a", "b") },
});

function itemWithPlan(id: string): ItemDetail {
  const base = episode(id);

  return { ...base, doc: { ...base.doc, feedback: [production] } };
}

describe("playing cut mapping", () => {
  test("a playing or scrubbing player names the cut under the playhead", async () => {
    const { cutMap } = await import("../web/src/lib/cut-map.ts");
    const { playingCutForPlayer } = await import("../web/src/lib/playing-cut.ts");
    const segments = cutMap(film, plan("a", "b")).segments;
    const loose = cutMap(video([scene("a"), scene("loose")]), plan("a")).segments;
    expect(playingCutForPlayer("item", segments, playerFor(0.5, false))).toEqual({
      itemId: "item",
      shotId: "a",
    });
    expect(playingCutForPlayer("item", segments, playerFor(1.5, true, true))).toEqual({
      itemId: "item",
      shotId: "b",
    });
    expect(playingCutForPlayer("item", segments, playerFor(0.5, true))).toBeUndefined();
    expect(playingCutForPlayer("item", loose, playerFor(1.5, false))).toBeUndefined();
    expect(playingCutForPlayer("item", segments, playerFor(2, false))).toBeUndefined();
  });
});

describe("playing cut sync", () => {
  test("publishing updates the session once per changed cut", async () => {
    const { EditorSession } = await import("../web/src/lib/editor-session.ts");
    const { publishPlayingCut, readStoredPlayingCut } = await playingCut();
    const session = new EditorSession();
    let changes = 0;
    session.subscribe(() => {
      changes += 1;
    });
    publishPlayingCut(session, { itemId: "one", shotId: "a" });
    expect(session.get("playingCut")).toEqual({ itemId: "one", shotId: "a" });
    expect(Option.getOrUndefined(readStoredPlayingCut())).toEqual({ itemId: "one", shotId: "a" });
    expect(changes).toBe(1);
    publishPlayingCut(session, { itemId: "one", shotId: "a" });
    expect(changes).toBe(1);
    publishPlayingCut(session, { itemId: "one", shotId: "b" });
    expect(changes).toBe(2);
    expect(session.get("playingCut")).toEqual({ itemId: "one", shotId: "b" });
  });
  test("the playing highlight follows the open item and cross-window storage changes", async () => {
    const { PLAYING_CUT_STORAGE_KEY, publishPlayingCut, usePlayingCut } = await playingCut();
    const view = await board(episode("viewer"));
    const seen: (string | undefined)[] = [];

    function Probe({ itemId }: { itemId: string }) {
      seen.push(usePlayingCut(itemId));

      return null;
    }

    async function moveStorage(itemId: string, shotId: string) {
      const next = JSON.stringify({ itemId, shotId, publisher: "remote-window" });
      localStorage.setItem(PLAYING_CUT_STORAGE_KEY, next);
      await run(() => main.dispatchEvent(storageEvent(PLAYING_CUT_STORAGE_KEY, next)));
    }

    try {
      await view.render(createElement(Probe, { itemId: "one" }));
      expect(seen.at(-1)).toBeUndefined();
      await run(() => publishPlayingCut(view.session, { itemId: "one", shotId: "a" }));
      expect(seen.at(-1)).toBe("a");
      await view.render(createElement(Probe, { itemId: "two" }));
      expect(seen.at(-1)).toBeUndefined();
      await view.render(createElement(Probe, { itemId: "one" }));
      expect(seen.at(-1)).toBe("a");
      await run(() => publishPlayingCut(view.session, undefined));
      expect(seen.at(-1)).toBeUndefined();
      await moveStorage("one", "b");
      expect(seen.at(-1)).toBe("b");
      await moveStorage("two", "b");
      expect(seen.at(-1)).toBeUndefined();
      localStorage.setItem(PLAYING_CUT_STORAGE_KEY, "not json");
      await run(() => main.dispatchEvent(storageEvent(PLAYING_CUT_STORAGE_KEY, "not json")));
      expect(seen.at(-1)).toBeUndefined();
    } finally {
      await view.unmount();
    }
  });
  test("following the player moves the highlight, clears it on unmount, and leaves another item's entry", async () => {
    const { PLAYING_CUT_STORAGE_KEY, readStoredPlayingCut, useSyncPlayingCut } = await playingCut();
    const view = await board(episode("viewer"));
    const player = await fakePlayer(0.5);
    const stored = () => Option.getOrUndefined(readStoredPlayingCut());

    type S = { itemId: string; item: ItemDetail; player: Player; session: EditorSession };

    function SyncCut({ itemId, item, player: activePlayer, session }: S) {
      useSyncPlayingCut(itemId, item, activePlayer, film, session);

      return null;
    }

    const node = (itemId: string, item: ItemDetail) =>
      createElement(SyncCut, { itemId, item, player: player.player, session: view.session });

    let alive = true;

    try {
      const first = itemWithPlan("one");
      const second = itemWithPlan("two");
      await view.render(node("one", first));
      expect(view.session.get("playingCut")).toEqual({ itemId: "one", shotId: "a" });
      expect(stored()).toEqual({ itemId: "one", shotId: "a" });
      let changes = 0;
      view.session.subscribe(() => {
        changes += 1;
      });
      await run(() => player.notify(stateAt(0.5, false)));
      expect(changes).toBe(0);
      await run(() => player.notify(stateAt(1.5, false)));
      expect(changes).toBe(1);
      expect(view.session.get("playingCut")).toEqual({ itemId: "one", shotId: "b" });
      expect(stored()).toEqual({ itemId: "one", shotId: "b" });
      await run(() => player.notify(stateAt(1.5, false)));
      expect(changes).toBe(1);
      await run(() => player.notify(stateAt(2.5, false)));
      expect(changes).toBe(2);
      expect(view.session.get("playingCut")).toBeUndefined();
      expect(stored()).toBeUndefined();
      await run(() => player.notify(stateAt(0.5, false)));
      expect(view.session.get("playingCut")).toEqual({ itemId: "one", shotId: "a" });
      await view.render(node("two", second));
      expect(view.session.get("playingCut")).toEqual({ itemId: "two", shotId: "a" });
      expect(stored()).toEqual({ itemId: "two", shotId: "a" });
      await view.render(node("plain", episode("plain")));
      expect(view.session.get("playingCut")).toBeUndefined();
      expect(stored()).toBeUndefined();
      await view.render(node("two", second));
      expect(stored()).toEqual({ itemId: "two", shotId: "a" });
      localStorage.setItem(
        PLAYING_CUT_STORAGE_KEY,
        JSON.stringify({ itemId: "other", shotId: "b" }),
      );
      await view.unmount();
      alive = false;
      expect(view.session.get("playingCut")).toBeUndefined();
      expect(stored()).toEqual({ itemId: "other", shotId: "b" });
    } finally {
      if (alive) await view.unmount();
    }
  });
  test("pausing after a canvas mounts mid-playback clears the highlight instead of restoring its snapshot", async () => {
    const { readStoredPlayingCut, usePlayingCut, useSyncPlayingCut } = await playingCut();
    const view = await board(episode("viewer"));
    const item = itemWithPlan("viewer");
    const player = await fakePlayer(0.5);
    const stored = () => Option.getOrUndefined(readStoredPlayingCut());
    const seen: (string | undefined)[] = [];

    function Canvas({ itemId }: { itemId: string }) {
      seen.push(usePlayingCut(itemId));

      return null;
    }

    function Scene({ showCanvas }: { showCanvas: boolean }) {
      useSyncPlayingCut("viewer", item, player.player, film, view.session);

      return showCanvas ? createElement(Canvas, { itemId: "viewer" }) : null;
    }

    try {
      await view.render(createElement(Scene, { showCanvas: false }));
      expect(view.session.get("playingCut")).toEqual({ itemId: "viewer", shotId: "a" });
      expect(stored()).toEqual({ itemId: "viewer", shotId: "a" });
      await view.render(createElement(Scene, { showCanvas: true }));
      expect(seen.at(-1)).toBe("a");
      await run(() => player.notify(stateAt(0.5, true)));
      expect(seen.at(-1)).toBeUndefined();
      expect(view.session.get("playingCut")).toBeUndefined();
      expect(stored()).toBeUndefined();
      await view.render(createElement(Scene, { showCanvas: false }));
      await run(() => player.notify(stateAt(0.5, false)));
      expect(view.session.get("playingCut")).toEqual({ itemId: "viewer", shotId: "a" });
      await view.render(createElement(Scene, { showCanvas: true }));
      expect(seen.at(-1)).toBe("a");
      await run(() => view.session.set("playingCut", undefined));
      expect(seen.at(-1)).toBeUndefined();
      expect(stored()).toEqual({ itemId: "viewer", shotId: "a" });
    } finally {
      await view.unmount();
    }
  });
  test("a paused window leaves another window's playing entry and only its own pause clears it", async () => {
    const { readStoredPlayingCut, usePlayingCut, useSyncPlayingCut } = await playingCut();
    const first = await board(episode("viewer"));
    const second = await board(episode("viewer"));
    const playing = await fakePlayer(0.5);
    const paused = await fakePlayer(0.5, true);
    const stored = () => Option.getOrUndefined(readStoredPlayingCut());

    type Seen = (string | undefined)[];

    type Win = { item: ItemDetail; player: Player; session: EditorSession; seen: Seen };

    const seenFirst: Seen = [];
    const seenSecond: Seen = [];

    function Window({ item, player, session, seen }: Win) {
      useSyncPlayingCut("viewer", item, player, film, session);
      seen.push(usePlayingCut("viewer"));

      return null;
    }

    const node = (item: ItemDetail, player: Player, session: EditorSession, seen: Seen) =>
      createElement(Window, { item, player, session, seen });

    let secondAlive = true;

    try {
      const item = itemWithPlan("viewer");
      await first.render(node(item, playing.player, first.session, seenFirst));
      expect(seenFirst.at(-1)).toBe("a");
      expect(stored()).toEqual({ itemId: "viewer", shotId: "a" });
      await second.render(node(item, paused.player, second.session, seenSecond));
      expect(seenSecond.at(-1)).toBeUndefined();
      expect(stored()).toEqual({ itemId: "viewer", shotId: "a" });
      await second.render(node(itemWithPlan("viewer"), paused.player, second.session, seenSecond));
      expect(stored()).toEqual({ itemId: "viewer", shotId: "a" });
      await second.unmount();
      secondAlive = false;
      expect(seenFirst.at(-1)).toBe("a");
      expect(first.session.get("playingCut")).toEqual({ itemId: "viewer", shotId: "a" });
      expect(stored()).toEqual({ itemId: "viewer", shotId: "a" });
      await run(() => playing.notify(stateAt(0.5, true)));
      expect(seenFirst.at(-1)).toBeUndefined();
      expect(first.session.get("playingCut")).toBeUndefined();
      expect(stored()).toBeUndefined();
    } finally {
      if (secondAlive) await second.unmount();
      await first.unmount();
    }
  });
  test("a remote playback highlight survives a canvas remount while a local pause stays cleared", async () => {
    const { PLAYING_CUT_STORAGE_KEY, readStoredPlayingCut, usePlayingCut, useSyncPlayingCut } =
      await playingCut();

    const view = await board(episode("viewer"));
    const item = itemWithPlan("viewer");
    const player = await fakePlayer(0.5);
    const seen: (string | undefined)[] = [];
    const stored = () => Option.getOrUndefined(readStoredPlayingCut());

    function Canvas() {
      seen.push(usePlayingCut("viewer"));

      return null;
    }

    function Sync({ canvas }: { canvas: boolean }) {
      useSyncPlayingCut("viewer", item, player.player, film, view.session);

      return canvas ? createElement(Canvas) : null;
    }

    try {
      await view.render(createElement(Canvas));
      const remote = { itemId: "viewer", shotId: "b", publisher: "remote-window" };
      const encoded = JSON.stringify(remote);
      localStorage.setItem(PLAYING_CUT_STORAGE_KEY, encoded);
      await run(() => main.dispatchEvent(storageEvent(PLAYING_CUT_STORAGE_KEY, encoded)));
      expect(seen.at(-1)).toBe("b");
      await view.render(null);
      await view.render(createElement(Canvas));
      expect(seen.at(-1)).toBe("b");
      await view.render(createElement(Sync, { canvas: true }));
      expect(seen.at(-1)).toBe("a");
      await run(() => view.session.set("playingCut", undefined));
      await view.render(createElement(Sync, { canvas: false }));
      await view.render(createElement(Sync, { canvas: true }));
      expect(seen.at(-1)).toBeUndefined();
      expect(stored()).toEqual({ itemId: "viewer", shotId: "a" });
    } finally {
      await view.unmount();
    }
  });
  test("unknown publishers and delayed storage events do not resurrect a local cut after pause", async () => {
    const { PLAYING_CUT_STORAGE_KEY, usePlayingCut, useSyncPlayingCut } = await playingCut();
    const view = await board(episode("viewer"));
    const item = itemWithPlan("viewer");
    const player = await fakePlayer(0.5);
    const seen: (string | undefined)[] = [];
    const unknown = { itemId: "viewer", shotId: "b", publisher: "unknown-window" };

    function Canvas() {
      seen.push(usePlayingCut("viewer"));

      return null;
    }

    function Scene({ canvas }: { canvas: boolean }) {
      useSyncPlayingCut("viewer", item, player.player, film, view.session);

      return canvas ? createElement(Canvas) : null;
    }

    try {
      localStorage.setItem(PLAYING_CUT_STORAGE_KEY, JSON.stringify(unknown));
      await view.render(createElement(Canvas));
      expect(seen.at(-1)).toBeUndefined();
      await view.render(null);
      await view.render(createElement(Canvas));
      expect(seen.at(-1)).toBeUndefined();
      await view.render(createElement(Scene, { canvas: true }));
      expect(seen.at(-1)).toBe("a");
      await run(() => view.session.set("playingCut", undefined));
      expect(seen.at(-1)).toBeUndefined();
      const delayed = JSON.stringify({ ...unknown, publisher: "remote-window" });
      await run(() => main.dispatchEvent(storageEvent(PLAYING_CUT_STORAGE_KEY, delayed)));
      expect(seen.at(-1)).toBeUndefined();
      await view.render(createElement(Scene, { canvas: false }));
      await view.render(createElement(Scene, { canvas: true }));
      expect(seen.at(-1)).toBeUndefined();
    } finally {
      await view.unmount();
    }
  });
});

test("playing cut sky highlight strengthens at low zoom", async () => {
  using planFilm = spyOn(await import("../web/src/lib/plan-time.ts"), "usePlanFilm");
  planFilm.mockReturnValue(undefined);
  const { EditorContext } = await import("../web/src/lib/editor-context.ts");
  const { EditorSession } = await import("../web/src/lib/editor-session.ts");
  const { ReadOnlyCut } = await import("../web/src/components/editor/canvas-cut.tsx");
  using playingHook = spyOn(await playingCut(), "usePlayingCut");
  playingHook.mockReturnValue("a");
  const { PLAYING_CUT_LOW_ZOOM, playingCutRing } = await playingCut();
  const session = new EditorSession();
  const cut = shot("a");

  const render = (playing: boolean, lowZoom = false) => {
    const cutEl = createElement(ReadOnlyCut, { shot: cut, playing, lowZoom });
    const html = renderEnglish(createElement(EditorContext, { value: session }, cutEl));
    const tag = html.match(/<article\b[^>]*>/)?.[0] ?? "";

    return { tag, classes: tag.match(/class="([^"]*)"/)?.[1] ?? "" };
  };

  const [normal, lowZoom, paused] = [render(true), render(true, true), render(false)];
  expect(normal.tag).toContain('data-playing-cut=""');
  expect(paused.tag).not.toMatch(/data-playing-cut|-sky-|\bring-\d/);
  expect(normal.classes).toMatch(/\bborder-sky-500\b/);
  expect(normal.classes).toMatch(/(?=.*\bring-sky-)(?=.*\bshadow-sky-)(?=.*\bdark:ring-sky-)/);
  expect(ringWidth(lowZoom.classes)).toBeGreaterThan(ringWidth(normal.classes));
  const width = (zoom: number) => ringWidth(playingCutRing(zoom < PLAYING_CUT_LOW_ZOOM));
  expect([0.32, 0.5].every((zoom) => width(zoom) > width(1.0))).toBe(true);
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { freeTypes } = await import("../web/src/components/editor/canvas-free.tsx");
  const { PlanningContext } = await import("../web/src/components/editor/planning-context.ts");
  // SAFETY: the free cut reads only its item from planning.
  const planning = { item: episode("free") } as never;
  // SAFETY: FreeNode reads only data; the other NodeProps are unused.
  const face = { data: { item: { id: "cut", kind: "cut", shot: cut }, selected: true } } as never;
  const node = createElement(ReactFlowProvider, null, createElement(freeTypes.free, face));
  const flow = createElement(PlanningContext, { value: planning }, node);
  const html = renderEnglish(createElement(EditorContext, { value: session }, flow));
  const selected = html.match(/<article\b[^>]*>/)?.[0] ?? "";
  expect(selected).toContain('data-playing-cut=""');
  expect(selected).toMatch(/(?=.*\bborder-brand\b)(?=.*\bring-brand\/)(?=.*\boutline-sky-)/);
});
