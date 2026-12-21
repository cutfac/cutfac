/** A planning book, its requests and probes for the canvas window's request tests. */
import { spyOn } from "bun:test";

import { act, createElement, type ReactNode } from "react";

import type { CreativeRequest } from "../src/core/creative.ts";
import type { Planning, PlanVersion } from "../src/core/planning.ts";
import type { CanvasItem } from "../src/core/planningCanvas.ts";
import type { Feedback, ItemDetail } from "../web/src/api.ts";
import type { BoardPage, StoryPageLocks } from "../web/src/components/editor/creative-page.ts";
import type { SubmitOptions } from "../web/src/components/editor/planning-request.ts";
import type { EditorSession } from "../web/src/lib/editor-session.ts";
import { shotOf } from "./adoptionFixtures.ts";
import { board, main } from "./canvasWindowDom.ts";
import { episode } from "./editorTabsSupport.ts";

export const at = "2026-12-01T00:00:00.000Z";

const plan = { title: "Door", why: "Open", shots: [shotOf("door", 1)] };

export const request: Feedback = {
  id: "plan",
  at,
  author: "user",
  status: "open",
  body: "Plan the door scene",
  creative: { kind: "board" },
};

export const version = (id: string, parent?: string): PlanVersion => ({
  id,
  feedbackId: "plan",
  index: 0,
  at,
  value: { kind: "board", plan },
  ...(parent !== undefined && { parent }),
});

export const book = (current: string, versions: readonly PlanVersion[]): Planning => ({
  version: 1,
  created: at,
  current,
  versions,
  drafts: [],
});

/** The planning book once saved `revision` times, its canvas holding `items`. */
export const savedAt = (revision: number, items: readonly CanvasItem[] = []): Planning => ({
  ...book("v1", [version("v1")]),
  revision,
  ...(items.length > 0 && { canvas: { items } }),
});

const video = episode("video");

export const itemWith = (feedback: readonly Feedback[], planning?: Planning): ItemDetail => ({
  ...video,
  doc: { ...video.doc, feedback },
  ...(planning !== undefined && { planning }),
});

const produce = (base: string): CreativeRequest => ({
  kind: "produce",
  parent: "plan",
  base,
  plan,
});

export const production = (base: string): Feedback => ({
  id: "made",
  at,
  author: "user",
  status: "open",
  body: "Make the video",
  creative: produce(base),
});

export const noLocks: StoryPageLocks = {
  editing: false,
  history: false,
  preview: false,
  merging: false,
};

/** The editor with `item` open, its planning canvas in its own window unless `docked`. */
export async function canvasWindow(item: ItemDetail, docked = false) {
  const { useItemCanvas } = await import("../web/src/components/editor/item-canvas.ts");
  const { useEditorSession } = await import("../web/src/lib/editor-session.ts");
  const opened = await board(item);
  const seen: Array<ReturnType<typeof useItemCanvas>> = [];

  function Probe({ shown }: { shown: ItemDetail }) {
    seen.push(useItemCanvas(shown, useEditorSession().getRun(), noLocks, noop));

    return null;
  }

  /** Shows `shown`; another `editor` is the editor opened again, as after a tab switch. */
  const show = (shown: ItemDetail, editor = "first") =>
    opened.render(createElement(Probe, { shown, key: editor }));

  await show(item);
  const latest = () => seen.at(-1)!;

  if (!docked) await act(() => latest().detach.open());

  return { ...opened, show, latest, popup: () => main.popups.at(-1)! };
}

export const page: BoardPage = {
  kind: "board",
  key: "v1",
  feedback: { ...request, status: "resolved" },
  book: {
    ...book("v1", [version("v1")]),
    canvas: {
      items: [
        { id: "main", kind: "row", x: 0, y: 0, version: "v1" },
        { id: "note", kind: "note", x: 0, y: 0, text: "Warmer" },
      ],
    },
  },
  parent: undefined,
  saved: undefined,
  version: version("v1"),
  approval: false,
  question: false,
  pending: false,
  queued: false,
  base: plan,
  plan,
  edit: undefined,
  updated: false,
  compare: undefined,
  creative: { kind: "board", parent: "plan", base: "v1", plan },
};

/** The item as the server returns it once it took `feedback`, made from `v1`. */
const receipt = (feedback: Feedback, planning: Planning) => ({
  item: itemWith([page.feedback, feedback], planning),
  sent: "claude" as const,
  feedbackId: feedback.id,
  warnings: [],
});

/** The receipt for a production made from `v1`, saved as `base`. */
export const accepted = (base: string) =>
  receipt(
    production(base),
    book(base, base === "v1" ? [version("v1")] : [version("v1"), version(base, "v1")]),
  );

/** The receipt for a planning request `id`, not answered yet. */
export const acceptedAsk = (id: string, body: string) =>
  receipt({ id, at, author: "user", status: "open", body }, page.book);

export type Receipt = ReturnType<typeof accepted>;

interface RequestDeps {
  readonly isDetached?: () => boolean;
}

export async function requests(
  session: EditorSession,
  { isDetached = () => false }: RequestDeps = {},
) {
  const { planningRequests } = await import("../web/src/components/editor/planning-request.ts");
  const { api } = await import("../web/src/api.ts");
  const { en } = await import("../web/src/i18n/en.tsx");
  const { itemStore } = await import("../web/src/lib/item-store.ts");
  const item = itemWith([page.feedback], page.book);
  const store = itemStore(item.id, item);

  if (!store.active)
    await store.acceptPlanning(store.ticket(), {
      planning: page.book,
      revision: item.revisions.planning,
    });
  const post = spyOn(api, "requestEdit");

  const { submit, chat, revise } = planningRequests({
    page,
    item,
    session,
    story: en.story,
    agent: "claude",
    settings: {},
    attachments: [],
    disabled: false,
    writer: { flush: async () => {} },
    settledOps: async () => true,
    onRun: session.setRun,
    isDetached,
  });

  return {
    post,
    chat,
    revise,
    make: (options?: SubmitOptions) => submit("Make", { creative: produce("v1") }, options),
  };
}

type Post = Awaited<ReturnType<typeof requests>>["post"];

/** Starts `send` and waits until it reaches the server, which answers once `answer` is called. */
export async function sending(post: Post, send: () => Promise<boolean>) {
  const reply = Promise.withResolvers<Receipt>();
  post.mockReturnValueOnce(reply.promise);
  let done = Promise.resolve(false);

  await act(() => {
    done = send();
  });

  while (post.mock.calls.length === 0) await act(() => Promise.resolve());

  return (answer: Receipt) =>
    act(async () => {
      reply.resolve(answer);
      await done;
    });
}

/** The server's receipt for the request `post` last took, saved as `id`. */
export function receiptFor(post: Post, id: string): Receipt {
  const [, input] = post.mock.calls.at(-1)!;

  const feedback: Feedback = {
    id,
    at,
    author: "user",
    status: "open",
    body: input.body,
    ...(input.creative !== undefined && { creative: input.creative }),
    ...(input.canvas !== undefined && { canvas: { ...input.canvas, revision: 0 } }),
    ...(input.storyboard !== undefined && { storyboard: input.storyboard }),
  };

  return receipt(feedback, page.book);
}

type SetItem = (item: ItemDetail) => void;

/** What the server answers when an editor reads its item: `item`, once `held` lets it. */
interface FakeServer {
  item: ItemDetail;
  held: Promise<ItemDetail> | undefined;
}

/** Lets the work React has queued, and what it waits on, finish. */
export const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

/**
 * The editor open on `item`'s session, wired as ItemView wires it: `useItemStore` reads its item
 * from the server, which `serve` changes and `hold` keeps waiting.
 * `open` opens another editor on the session, as coming back to its tab does; `away` closes it.
 */
export async function editors(
  item: ItemDetail,
  inside?: (item: ItemDetail, setData: SetItem) => ReactNode,
) {
  const { useItemCanvas } = await import("../web/src/components/editor/item-canvas.ts");
  const { CanvasDetachContext } = await import("../web/src/components/editor/canvas-window.tsx");
  const { useEditorSession } = await import("../web/src/lib/editor-session.ts");
  const { itemStore, useItemStore } = await import("../web/src/lib/item-store.ts");
  const { api } = await import("../web/src/api.ts");

  type Seen = ReturnType<typeof useItemCanvas> & {
    readonly shown: ItemDetail | undefined;
    readonly setData: (item: ItemDetail) => Promise<ItemDetail | undefined>;
    readonly reload: () => Promise<void>;
    readonly onSent: () => void;
  };

  const server: FakeServer = { item, held: undefined };

  const read = spyOn(api, "item").mockImplementation(
    () => server.held ?? Promise.resolve(server.item),
  );

  const opened = await board(item);
  const seen: Seen[] = [];

  function Editor() {
    const session = useEditorSession();
    const live = useItemStore(item.id, session);
    const shown = live.data;
    const store = itemStore(item.id);
    const ticket = store.ticket();

    const setData = (next: ItemDetail) => store.accept(ticket, next, ["item", "history", "files"]);

    const canvas = useItemCanvas(shown, session.getRun(), noLocks, live.reload);

    // The chat composer's `onSent` in ItemView, as this render hands it out.
    const onSent = () => {
      if (!canvas.mainPage && !canvas.detach.isDetached()) session.set("storyPick", undefined);
    };

    seen.push({ ...canvas, shown, setData, reload: store.refresh, onSent });

    const content = shown === undefined ? null : inside?.(shown, setData);

    return createElement(CanvasDetachContext, { value: canvas.detach }, content);
  }

  const open = async (editor = "first") => {
    if (!opened.session.item) itemStore(item.id).expire();
    await act(async () => {
      await opened.render(createElement(Editor, { key: editor }));
    });
    await settle();
  };

  await open();

  return {
    ...opened,
    open,
    away: () => opened.render(null),
    latest: () => seen.at(-1)!,
    popup: () => main.popups.at(-1)!,
    serve: (next: ItemDetail) => {
      server.item = next;
    },
    /** Holds the server's reads until the returned release answers them with what it serves then. */
    hold: () => {
      const reply = Promise.withResolvers<ItemDetail>();
      server.held = reply.promise;

      return async () => {
        server.held = undefined;
        reply.resolve(server.item);
        await settle();
      };
    },
    unmount: async () => {
      await opened.unmount();
      read.mockRestore();
    },
  };
}

const noop = () => {};

/**
 * The planning controller on `shownPage`, its canvas in its own window when `beside`. `setBusy`
 * changes whether an agent is at work, as its run starting does.
 */
export async function controller(
  shownPage: BoardPage,
  item: ItemDetail,
  busy: boolean,
  beside = false,
) {
  const { usePlanningController } =
    await import("../web/src/components/editor/planning-controller.tsx");

  const { CanvasDetachContext } = await import("../web/src/components/editor/canvas-window.tsx");
  const { itemStore } = await import("../web/src/lib/item-store.ts");
  const store = itemStore(item.id, item);
  await store.acceptPlanning(store.ticket(), {
    planning: shownPage.book,
    revision: item.revisions.planning,
  });
  const opened = await board(item);
  const seen: Array<ReturnType<typeof usePlanningController>> = [];

  const detach = {
    detached: beside,
    isDetached: () => beside,
    open: noop,
    dock: noop,
    reveal: noop,
  };

  function Probe({ working }: { working: boolean }) {
    seen.push(
      usePlanningController({
        page: shownPage,
        item,
        onItem: () => {},
        onRun: () => {},
        agent: "claude",
        settings: {},
        busy: working,
      }),
    );

    return null;
  }

  const show = (working: boolean) =>
    opened.render(
      createElement(CanvasDetachContext, { value: detach }, createElement(Probe, { working })),
    );

  await show(busy);

  return { ...opened, latest: () => seen.at(-1)!, setBusy: show };
}
