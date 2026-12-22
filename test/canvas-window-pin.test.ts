import { expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";

import type { StoryPick } from "../web/src/lib/storyboard.ts";
import { board, installFakeWindow } from "./canvasWindowDom.ts";
import {
  accepted,
  acceptedAsk,
  book,
  canvasWindow,
  controller,
  itemWith,
  page,
  receiptFor,
  requests,
  sending,
  version,
  type Receipt,
} from "./canvasWindowPlanning.ts";

installFakeWindow();

const item = itemWith([page.feedback], page.book);

const shown = { id: "plan", index: 0, version: "v1" };

type Requests = Awaited<ReturnType<typeof requests>>;

type Move = "detach" | "dock";

/**
 * Sends a request from the canvas docked on an implicit pick, moves the canvas by `moves` before
 * the server takes it, and returns the pick after.
 */
async function sentWhile(
  send: (sent: Requests) => Promise<boolean>,
  receipt: Receipt,
  moves: readonly Move[],
) {
  const { session, latest, unmount } = await canvasWindow(item, true);
  const sent = await requests(session, { isDetached: () => latest().detach.isDetached() });

  try {
    const answer = await sending(sent.post, () => send(sent));

    for (const move of moves)
      await act(() => (move === "detach" ? latest().detach.open() : latest().detach.dock()));

    await answer(receipt);

    return session.get("storyPick");
  } finally {
    sent.post.mockRestore();
    await unmount();
  }
}

const chat = (sent: Requests) => sent.chat("Warmer");

const revise = (sent: Requests) => sent.revise("Warmer", undefined, ["note"]);

const make = (sent: Requests) => sent.make();

test("a planning request sent before the canvas moves to its own window still follows it there, and once docked again", async () => {
  for (const moves of [["detach"], ["detach", "dock"]] satisfies Move[][]) {
    const chatted = await sentWhile(chat, acceptedAsk("chat", "Warmer"), moves);
    expect(chatted).toMatchObject({ id: "chat", index: 0 });

    const revised = await sentWhile(revise, acceptedAsk("ask", "Warmer"), moves);
    expect(revised).toMatchObject({ id: "ask", index: 0, back: shown });
  }
});

test("a production from a draft goes back to the editor if the canvas docks again before it is taken", async () => {
  expect(await sentWhile(make, accepted("draft"), ["detach", "dock"])).toBeNull();
  expect(await sentWhile(make, accepted("draft"), ["detach"])).toEqual({
    ...shown,
    version: "draft",
  });
});

test("a pin outlives a restore of the session and still follows a note request", async () => {
  const { pinPage } = await import("../web/src/components/editor/pick-identity.ts");
  const { EditorSession } = await import("../web/src/lib/editor-session.ts");
  const { readSessions, writeSessions } = await import("../web/src/lib/editor-snapshot.ts");
  const { session, unmount } = await board(item);
  pinPage(session, page);
  const [saved] = readSessions("ws", writeSessions("ws", [session.snapshot()!], [item.id]));
  const restored = new EditorSession(undefined, saved);
  restored.rememberItem(item);
  const sent = await requests(restored);

  try {
    expect(restored.get("storyPick")).toMatchObject(shown);
    sent.post.mockResolvedValueOnce(acceptedAsk("ask", "Warmer"));
    await revise(sent);
    expect(restored.get("storyPick")).toMatchObject({ id: "ask", index: 0, back: shown });
  } finally {
    sent.post.mockRestore();
    await unmount();
  }
});

test("a pin keeps following note requests one after another", async () => {
  const { pinPage } = await import("../web/src/components/editor/pick-identity.ts");
  const { session, unmount } = await board(item);
  const sent = await requests(session);

  try {
    pinPage(session, page);

    for (const id of ["first", "second"]) {
      sent.post.mockResolvedValueOnce(acceptedAsk(id, "Warmer"));
      await revise(sent);
      expect(session.get("storyPick")).toMatchObject({ id, index: 0 });
    }
  } finally {
    sent.post.mockRestore();
    await unmount();
  }
});

test("a production taken after the editor tab was switched away and back goes by the canvas window open now", async () => {
  for (const docked of [true, false]) {
    const { session, show, latest, popup, unmount } = await canvasWindow(item, docked);
    await act(() => session.set("storyPick", shown));
    const sent = await requests(session, { isDetached: latest().detach.isDetached });

    try {
      const answer = await sending(sent.post, () => sent.make());
      await show(item, "again");

      if (docked) await act(() => latest().detach.open());

      await answer(accepted("v1"));
      expect(session.get("storyPick")).toBe(docked ? shown : null);
      expect(popup().closed).toBe(!docked);
    } finally {
      sent.post.mockRestore();
      await unmount();
    }
  }
});

test("a version saved while the canvas moves to its own window opens on the saved version", async () => {
  const { pinPage } = await import("../web/src/components/editor/pick-identity.ts");
  const { api } = await import("../web/src/api.ts");
  const { session, latest, unmount } = await controller(page, item, false);

  const change = spyOn(api, "changePlanning").mockImplementation(async () => {
    pinPage(session, page);

    return { planning: book("saved", [version("v1"), version("saved", "v1")]), revision: "saved" };
  });

  try {
    await act(() => latest().select("checkpoint"));
    expect(session.get("storyPick")).toEqual({ ...shown, version: "saved" });
  } finally {
    change.mockRestore();
    await unmount();
  }
});

test("a page picked while a version saves stays, even the same version or its cuts", async () => {
  const { api } = await import("../web/src/api.ts");
  const { session, latest, unmount } = await controller(page, item, false);
  let picked: StoryPick = { ...shown };

  const change = spyOn(api, "changePlanning").mockImplementation(async () => {
    session.set("storyPick", picked);

    return { planning: book("saved", [version("v1"), version("saved", "v1")]), revision: "saved" };
  });

  try {
    await act(() => latest().select("checkpoint"));
    expect(session.get("storyPick")).toBe(picked);

    picked = { ...shown, selected: [0] };
    await act(() => latest().select("fork"));
    expect(session.get("storyPick")).toBe(picked);
  } finally {
    change.mockRestore();
    await unmount();
  }
});

test("returning to the original page during a detached request is still a choice", async () => {
  const { session, latest, unmount } = await canvasWindow(item);
  const sent = await requests(session, { isDetached: latest().detach.isDetached });

  try {
    await act(() => session.set("storyPick", shown));
    const answer = await sending(sent.post, () => chat(sent));
    await act(() => session.set("storyPick", { ...shown, selected: [0] }));
    await act(() => session.set("storyPick", shown));
    await answer(acceptedAsk("chat", "Warmer"));
    expect(session.get("storyPick")).toBe(shown);
  } finally {
    sent.post.mockRestore();
    await unmount();
  }
});

test("selecting a cut in the detached canvas keeps that page when a request lands", async () => {
  const { api } = await import("../web/src/api.ts");

  const { StoryProvider, useStoryInteraction } =
    await import("../web/src/components/editor/story-interaction.tsx");

  const interactions: Array<ReturnType<typeof useStoryInteraction>> = [];

  function Probe() {
    interactions.push(useStoryInteraction());

    return null;
  }

  const story = createElement(StoryProvider, null, createElement(Probe));
  const { session, latest, unmount } = await controller(page, item, false, true, story);
  using post = spyOn(api, "requestEdit");

  try {
    await act(() => session.set("storyPick", shown));
    const answer = await sending(post, () => latest().chat("Warmer"));
    await act(() => interactions.at(-1)!.dispatch({ type: "select", target: { selected: [1] } }));
    await answer(receiptFor(post, "chat"));
    expect(session.get("storyPick")).toBe(shown);
  } finally {
    await unmount();
  }
});

test("Make and Apply beside the editor keep a page picked while their row is placed", async () => {
  const { api } = await import("../web/src/api.ts");
  const rowless = { ...page.book, canvas: { items: [] } };
  const temporary = { ...page, book: rowless };
  const opened = await controller(temporary, itemWith([page.feedback], rowless), false, true);
  const { session, latest, unmount } = opened;
  const other = { id: "other", index: 0, version: "v9" };

  const change = spyOn(api, "changePlanning").mockImplementation(async (_, input) => {
    session.set("storyPick", other);

    if (input.kind !== "canvas" || input.ops[0].op !== "add") throw new Error("Expected a row");

    return { planning: { ...rowless, canvas: { items: [input.ops[0].item] } }, revision: "placed" };
  });

  const post = spyOn(api, "requestEdit").mockResolvedValue(accepted("draft"));

  try {
    for (const start of [() => latest().make(), () => latest().adopt(["door"], "Brighter")]) {
      await act(() => session.set("storyPick", undefined));
      expect(await act(start)).toBe(true);
      expect(change).toHaveBeenCalledTimes(1);
      expect(session.get("storyPick")).toBe(other);
      change.mockClear();
    }
  } finally {
    change.mockRestore();
    post.mockRestore();
    await unmount();
  }
});

test("Make and Apply on a docked canvas go to the editor even when renaming the row picked its page while the row was placed", async () => {
  const { api } = await import("../web/src/api.ts");
  const rowless = { ...page.book, canvas: { items: [] } };
  const temporary = { ...page, book: rowless };
  const opened = await controller(temporary, itemWith([page.feedback], rowless), false);
  const { session, latest, unmount } = opened;
  let placing = false;
  let renamed: StoryPick | null | undefined;

  // The first save is the row being placed; the rename lands while it is on its way.
  let saved: typeof page.book = temporary.book;

  const change = spyOn(api, "changePlanning").mockImplementation(async (_, input) => {
    if (placing) {
      latest().change({ kind: "board", plan: { ...page.plan, title: "Doorway" } });
      renamed = session.get("storyPick");
    }

    placing = false;

    if (input.kind === "canvas" && input.ops[0].op === "add")
      saved = { ...rowless, canvas: { items: [input.ops[0].item] } };

    if (input.kind === "draft")
      saved = { ...saved, drafts: [{ base: input.base, token: "typed", value: input.value }] };

    return { planning: saved, revision: "placed" };
  });

  const post = spyOn(api, "requestEdit").mockResolvedValue(accepted("draft"));
  const landed = [];

  try {
    for (const start of [() => latest().make(), () => latest().adopt(["door"], "Brighter")]) {
      await act(() => {
        session.set("storyPick", undefined);
        session.set("tab", "details");
      });

      placing = true;
      const sent = await act(start);

      landed.push({ sent, renamed, after: session.get("storyPick"), tab: session.get("tab") });
    }
  } finally {
    change.mockRestore();
    post.mockRestore();
    await unmount();
  }

  const made = { sent: true, renamed: shown, after: null, tab: "chat" };
  expect(landed).toEqual([made, made]);
});
