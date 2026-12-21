/** An editor and the planning canvas showing one item, for what each does while the other works. */
import { spyOn } from "bun:test";

import { act, createElement, Fragment, useMemo } from "react";

import type { Planning } from "../src/core/planning.ts";
import type { CanvasItem } from "../src/core/planningCanvas.ts";
import type { ItemDetail, MediaVersion } from "../web/src/api.ts";
import type { BoardPage } from "../web/src/components/editor/creative-page.ts";
import { editors, page, settle } from "./canvasWindowPlanning.ts";

type SetItem = (item: ItemDetail) => void;

const noop = () => {};

/** `page` on `book`, its plan the draft saved there, as `useStoryPage` reads a board page. */
function pageOn(book: Planning): BoardPage {
  const saved = book.drafts.find((draft) => draft.base === page.key);
  const plan = saved?.value.kind === "board" ? saved.value.plan : page.plan;

  return { ...page, book, saved, plan };
}

/** The planning canvas on the item's planning book, showing its results through `setData`. */
export async function planningCanvas() {
  const { usePlanningController } =
    await import("../web/src/components/editor/planning-controller.tsx");

  const seen: Array<ReturnType<typeof usePlanningController>> = [];

  function Canvas({ shown, setData }: { shown: ItemDetail; setData: SetItem }) {
    const planning = shown.planning ?? page.book;
    const shownPage = useMemo(() => pageOn(planning), [planning]);
    const props = { item: shown, onItem: setData, onRun: noop, agent: "claude" as const };

    seen.push(usePlanningController({ ...props, page: shownPage, settings: {}, busy: false }));

    return null;
  }

  return { Canvas, canvas: () => seen.at(-1)! };
}

/**
 * An editor showing `shown` with the planning canvas, whose writes the server answers with `answer`.
 */
export async function savedCanvas(shown: ItemDetail, answer: Planning) {
  const { api } = await import("../web/src/api.ts");

  const saves = spyOn(api, "changePlanning").mockImplementation(async (_, change) => ({
    planning: change.kind === "canvas" ? answer : (shown.planning ?? page.book),
    revision: "saved",
  }));

  const { Canvas, canvas } = await planningCanvas();

  const opened = await editors(shown, (item, setData) =>
    createElement(Canvas, { shown: item, setData }),
  );

  return {
    ...opened,
    canvas,
    /** Adds `item` to the canvas and waits for the server's answer. */
    add: async (item: CanvasItem) => {
      await act(() => canvas().commitCanvas([{ op: "add", item }]));
      await settle();
    },
    unmount: async () => {
      await opened.unmount();
      saves.mockRestore();
    },
  };
}

/**
 * A server reached through `fetch`, as the API client reaches it, that keeps `shown`'s planning
 * book. A canvas save makes it `saved`; Undo and a version put back answer with the book as it is.
 * The video has no composition.
 */
function planningServer(shown: ItemDetail, saved: Planning) {
  let book = shown.planning ?? page.book;
  const reached: string[] = [];

  async function respond(input: RequestInfo | URL, init?: RequestInit) {
    const url = new URL(String(input), "http://board");

    if (url.pathname === "/api/item/composition") return Response.json(null);

    if ((init?.method ?? "GET") === "GET")
      return url.pathname === "/api/items"
        ? Response.json([])
        : new Response("{}", { status: 404 });

    if (url.pathname.startsWith("/api/item/history/")) {
      reached.push(url.pathname.slice("/api/item/history/".length));

      return Response.json({ ...shown, planning: book, updatedAt: shown.updatedAt + 1 });
    }

    if (url.pathname !== "/api/item/planning") return new Response("{}", { status: 404 });
    reached.push("canvas");
    book = saved;

    return Response.json({ planning: book, revision: "saved" });
  }

  const fetched = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: fetch.preconnect }),
  );

  return { reached, restore: () => fetched.mockRestore() };
}

const before: MediaVersion = {
  id: "before",
  media: "video.mp4",
  file: "edits/before.mp4",
  at: "2026-12-01T00:00:00.000Z",
  size: 1,
};

/**
 * The editor showing `shown`, its video's history beside the canvas in its own window, on
 * `planningServer`: writes go through the API client, as in the app.
 */
export async function videoBesideCanvasWindow(shown: ItemDetail, saved: Planning) {
  const { useItemHistory } = await import("../web/src/components/editor/use-item-history.ts");
  const histories: Array<ReturnType<typeof useItemHistory>> = [];
  const server = planningServer(shown, saved);
  const { Canvas, canvas } = await planningCanvas();

  function VideoHistory({ item, setData }: { item: ItemDetail; setData: SetItem }) {
    histories.push(useItemHistory(setData, item, undefined, (doc) => doc, noop));

    return null;
  }

  const opened = await editors(shown, (item, setData) =>
    createElement(
      Fragment,
      null,
      createElement(VideoHistory, { item, setData }),
      createElement(Canvas, { shown: item, setData }),
    ),
  );

  // The canvas has its own window once a planning page is picked.
  act(() => opened.session.set("storyPick", { id: "plan", index: 0, version: "v1" }));
  await act(() => opened.latest().detach.open());

  return {
    ...opened,
    canvas,
    /** The writes that reached the server, in the order they did. */
    reached: () => [...server.reached],
    /** Presses Undo on the video, as its button, its shortcut and the menu do. */
    undo: async () => {
      await act(() => histories.at(-1)!.step("undo", shown.id));
      await settle();
    },
    /** Puts back a version of the video from its history. */
    restore: async () => {
      await act(() => histories.at(-1)!.restore(shown.id, before));
      await settle();
    },
    dock: () => act(() => opened.latest().detach.dock()),
    unmount: async () => {
      await opened.unmount();
      server.restore();
    },
  };
}
