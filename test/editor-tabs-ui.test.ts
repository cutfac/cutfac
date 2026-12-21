import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";

import "./renderEnglish.ts";
import { itemNotFoundMessage } from "../src/core/errors.ts";
import type { ItemDetail, ItemSummary } from "../web/src/api.ts";
import { LiveState } from "../web/src/lib/live.ts";
import { editor, episode, saving } from "./editorTabsSupport.ts";
import {
  mount,
  noop,
  restorePointerDragHost,
  setupPointerDragHost,
  video,
} from "./itemPointerDragSupport.ts";

beforeAll(async () => {
  await setupPointerDragHost();
  Object.assign(ResizeObserver.prototype, { disconnect: noop });
});

afterAll(restorePointerDragHost);

async function tabs() {
  const { EditorTabs } = await import("../web/src/components/editor/tab-bar.tsx");
  const { ItemPointerProvider } = await import("../web/src/components/item-pointer-provider.tsx");
  const hooks = await import("../web/src/hooks.ts");
  const { api } = await import("../web/src/api.ts");
  const board = await mount();
  const item = spyOn(api, "item");
  const live = spyOn(hooks, "useLive");
  const { sessions } = saving();

  async function show(route: string, data: ItemSummary[]) {
    location.hash = hooks.href("item", route);
    live.mockReturnValue({ state: LiveState.Loaded({ data }), data, reload: noop, setData: noop });
    const scope = { children: createElement(EditorTabs, { sessions, route }) };
    await act(async () => {
      await board.show(createElement(ItemPointerProvider, scope));
    });
  }

  return {
    sessions,
    show,
    item,
    async [Symbol.asyncDispose]() {
      live.mockRestore();
      item.mockRestore();
      await board[Symbol.asyncDispose]();
    },
  };
}

const missing = (id: string) => new Error(itemNotFoundMessage(id));

test("confirmed deletion opens the neighboring tab, then the board even on first load", async () => {
  await using ui = await tabs();
  const { sessions, show, item } = ui;
  const fresh = { ...video, id: "fresh" };
  item.mockImplementation((id) => Promise.reject(missing(id)));
  editor(sessions, video.id);
  editor(sessions, fresh.id);
  await show(fresh.id, [video, fresh]);
  await show(fresh.id, [video]);
  expect(sessions.tabs().ids).toEqual(["intro"]);
  expect(location.hash).toBe("#/item/intro");

  await show(video.id, []);
  expect(sessions.tabs().ids).toEqual([]);
  expect(location.hash).toBe("#/board");
});

test("a successful check lasts until the video appears and disappears again", async () => {
  await using ui = await tabs();
  const { sessions, show, item } = ui;
  editor(sessions, video.id);
  item.mockResolvedValueOnce(episode(video.id)).mockRejectedValue(missing(video.id));
  await show(video.id, [video]);
  await show(video.id, []);
  await show(video.id, []);
  expect(item).toHaveBeenCalledTimes(1);
  expect(sessions.tabs().ids).toEqual(["intro"]);
  expect(location.hash).toBe("#/item/intro");
  await show(video.id, [video]);
  await show(video.id, []);
  expect(location.hash).toBe("#/board");
});

test("a video under raw/ shares one pending and successful check across list refreshes", async () => {
  await using ui = await tabs();
  const { sessions, show, item } = ui;
  const id = "raw/hidden";
  const check = Promise.withResolvers<ItemDetail>();
  item.mockReturnValue(check.promise);
  editor(sessions, id);
  await show(id, []);
  await show(id, [video]);
  await act(async () => check.resolve(episode(id)));
  await show(id, []);
  await show(id, [video]);
  expect(item).toHaveBeenCalledTimes(1);
  expect(sessions.tabs().ids).toEqual([id]);
});

test("a server error allows one retry on the next refresh to confirm deletion", async () => {
  await using ui = await tabs();
  const { sessions, show, item } = ui;
  editor(sessions, video.id);
  const retry = Promise.withResolvers<ItemDetail>();
  item.mockRejectedValueOnce(new Error("500 Internal Server Error")).mockReturnValue(retry.promise);
  await show(video.id, []);
  expect(sessions.tabs().ids).toEqual(["intro"]);
  expect(item).toHaveBeenCalledTimes(1);
  await show(video.id, []);
  expect(item).toHaveBeenCalledTimes(2);
  await show(video.id, []);
  await act(async () => retry.reject(missing(video.id)));
  expect(item).toHaveBeenCalledTimes(2);
  expect(sessions.tabs().ids).toEqual([]);
  expect(location.hash).toBe("#/board");
});

test("persistent read errors stop after one retry per absence", async () => {
  await using ui = await tabs();
  const { sessions, show, item } = ui;
  editor(sessions, video.id);
  item.mockRejectedValue(new Error("invalid item.yaml"));
  await show(video.id, []);
  await show(video.id, []);
  await show(video.id, []);
  expect(item).toHaveBeenCalledTimes(2);
  expect(sessions.tabs().ids).toEqual(["intro"]);
});

test("NFD matches the active video without a lookup, but inactive tabs require exact IDs", async () => {
  await using ui = await tabs();
  const { sessions, show, item } = ui;
  const id = "여름A";
  editor(sessions, "INTRO");
  editor(sessions, id);
  item.mockRejectedValue(missing(id));
  await show(id, [video, { ...video, id: id.normalize("NFD") }]);
  expect(sessions.tabs().ids).toEqual([id]);
  expect(item).not.toHaveBeenCalled();
  await show(id, [video, { ...video, id: "여름a" }]);
  expect(location.hash).toBe("#/board");
});

test("a missing video opened at a scene closes on first load", async () => {
  await using ui = await tabs();
  const { sessions, show, item } = ui;
  const scene = "intro/edits/scenes/abcdef12/1";
  editor(sessions, video.id, scene);
  item.mockImplementation((id) => Promise.reject(missing(id)));
  await show(scene, []);
  expect(sessions.tabs().ids).toEqual([]);
  expect(location.hash).toBe("#/board");
});

test.each(["closed", "navigated", "reappeared"])(
  "a late not-found cannot redirect after the user or list changed: %s",
  async (change) => {
    await using ui = await tabs();
    const { sessions, show, item } = ui;
    const check = Promise.withResolvers<ItemDetail>();
    item.mockReturnValue(check.promise);
    editor(sessions, video.id);
    await show(video.id, []);
    expect(item).toHaveBeenCalledTimes(1);

    if (change === "closed")
      await act(() => {
        sessions.closeTab(video.id);
      });
    else if (change === "navigated") location.hash = "#/item/other";
    else await show(video.id, [video]);

    if (change === "reappeared") expect(item.mock.calls[0]?.[1]?.aborted).toBe(true);

    await act(async () => check.reject(missing(video.id)));
    expect(location.hash).toBe(change === "navigated" ? "#/item/other" : "#/item/intro");
    expect(sessions.tabs().ids).toEqual(change === "closed" ? [] : ["intro"]);
  },
);
