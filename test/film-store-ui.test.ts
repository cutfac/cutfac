import { expect, spyOn, test } from "bun:test";

import { act, createElement, useLayoutEffect } from "react";
import { toast } from "sonner";

import type { LiveComposition } from "../src/core/composition.ts";
import type { ItemDetail, MediaVersion } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { board, installFakeWindow } from "./canvasWindowDom.ts";
import { live, noop } from "./canvasWindowFilmRow.ts";
import { savedAt } from "./canvasWindowPlanning.ts";
import { episode } from "./editorTabsSupport.ts";

installFakeWindow();

interface Server {
  item: ItemDetail;
  film: LiveComposition;
  held?: Promise<Response>;
}

const earlier: MediaVersion = {
  id: "first",
  at: "2026-12-01",
  file: "history/first.mp4",
  media: live.film.output,
  size: 1,
  revision: "old",
};

function video(id: string): ItemDetail {
  const item = episode(id);

  return {
    ...item,
    planning: savedAt(2),
    revisions: { ...item.revisions, history: "h1" },
    history: {
      cursor: 1,
      heads: {},
      versions: [earlier],
      entries: [
        {
          id: "rename",
          at: earlier.at,
          kind: "details",
          before: { title: "Before" },
          after: { title: id },
        },
      ],
    },
  };
}

async function editor(id: string) {
  const { useDownload } = await import("../web/src/lib/download.ts");
  const { useEditorPlayback } = await import("../web/src/components/editor/use-editor-playback.ts");
  const { useItemHistory } = await import("../web/src/components/editor/use-item-history.ts");
  const { useComposition } = await import("../web/src/components/editor/composition.tsx");
  const { useItemStore, itemStore } = await import("../web/src/lib/item-store.ts");
  const original = video(id);
  const opened = await board(original);
  const { session } = opened;
  const { EventSource } = globalThis;

  class Feed extends EventTarget {
    static active: Feed;

    constructor() {
      super();
      Feed.active = this;
    }
    close() {}
  }

  Object.assign(globalThis, { EventSource: Feed });

  const writes: Request[] = [];
  const answer = Promise.withResolvers<Response>();

  const server: Server = { item: original, film: live };

  const respond = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://board");

    if (init?.method === "POST") {
      writes.push(new Request(url, init));

      return answer.promise;
    }

    if (url.pathname === "/api/item") return Response.json(server.item);

    if (url.pathname === "/api/item/composition") {
      if (url.searchParams.has("revision")) return Response.json({ ...live, revision: "old" });

      return server.held ?? Response.json(server.film);
    }

    return new Response(null, { status: 404 });
  };

  const network = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: fetch.preconnect }),
  );

  function useView() {
    const { data, reload } = useItemStore(id, session);

    const playback = useEditorPlayback(
      id,
      data,
      session.player,
      session.getRun(),
      session.get("target"),
      reload,
    );

    const current = playback.live;

    const history = useItemHistory(
      reload,
      data,
      current && { revision: current.revision, output: current.film.output },
      playback.showComposition,
      playback.reloadComposition,
    );

    const canvas = useComposition(id);

    return { ...playback, history, canvas, data, download: useDownload(id) };
  }

  let view: ReturnType<typeof useView>;

  function Editor() {
    const state = useView();
    useLayoutEffect(() => {
      view = state;
    });

    return null;
  }

  const show = (key: string) => opened.render(createElement(Editor, { key }));
  await show("first");

  return {
    original,
    server,
    session,
    writes,
    show,
    view: () => view,
    store: itemStore(id),
    split: () => act(async () => view.clips.apply(() => ({ kind: "split", at: 15 }))),
    event: (film: LiveComposition) =>
      act(async () => {
        Feed.active.dispatchEvent(new MessageEvent("composition", { data: JSON.stringify(film) }));
      }),
    reply: (result: Response) => act(async () => answer.resolve(result)),
    async [Symbol.asyncDispose]() {
      await opened.unmount();
      network.mockRestore();
      Object.assign(globalThis, { EventSource });
    },
  };
}

test("a late split answer after an agent edit waits for a fresh read without reverting the film", async () => {
  await using ui = await editor("late-split");
  const before = toast.getHistory();
  await ui.split();
  expect(await ui.writes[0]!.json()).toMatchObject({ revision: "r1" });
  ui.server.film = { ...live, revision: "agent" };
  await ui.event(ui.server.film);
  expect(ui.view().live?.revision).toBe("agent");
  const fresh = Promise.withResolvers<Response>();
  ui.server.held = fresh.promise;
  await ui.reply(Response.json({ ...live, revision: "split" }));
  const waiting = ui.view().clips.pending;
  const shown = ui.view().live?.revision;
  await act(async () => fresh.resolve(Response.json({ ...live, revision: "latest" })));
  expect({ waiting, shown, now: ui.view().live?.revision }).toEqual({
    waiting: true,
    shown: "agent",
    now: "latest",
  });
  expect(ui.session.composition?.revision).toBe("latest");
  expect(toast.getHistory().filter((notice) => !before.includes(notice))).toEqual([]);
});

test("a delayed composition event cannot replace a saved split in the editor or the canvas", async () => {
  await using ui = await editor("late-event");
  await ui.split();
  ui.server.film = { ...live, revision: "split" };
  await ui.reply(Response.json(ui.server.film));
  const before = ui.view().canvas.data?.revision;
  ui.server.film = { ...ui.server.film, published: true };
  await ui.event(live);
  expect([before, ui.view().live?.revision, ui.view().canvas.data?.revision]).toEqual([
    "split",
    "split",
    "split",
  ]);
  expect(ui.session.composition?.revision).toBe("split");
  expect(ui.view().live?.published).toBe(true);
});

test("an old split cannot install its film on a replacement item with the same id", async () => {
  await using ui = await editor("replaced-split");
  await ui.split();
  ui.server.item = episode(ui.original.id, "2026-12-22");
  ui.server.film = { ...live, revision: "replacement" };
  await act(() => ui.store.refresh());
  await ui.reply(Response.json({ ...live, revision: "split" }));
  expect(ui.view().live?.revision).toBe("replacement");
  expect(ui.session.composition?.revision).toBe("replacement");
});

test("replacing a video cannot hide a late free-limit refusal for a split", async () => {
  await using ui = await editor("replaced-split-error");
  using errors = spyOn(toast, "error").mockReturnValue("");
  await ui.split();
  ui.server.item = episode(ui.original.id, "2026-12-22");
  await act(() => ui.store.refresh());
  await ui.reply(Response.json({ error: "Limit reached" }, { status: 402 }));
  expect(errors.mock.calls.map(([message]) => message)).toEqual([en.plan.limitReached]);
});

test("a stale download refreshes the item and film and shows the localized stale notice", async () => {
  await using ui = await editor("stale-download");
  using errors = spyOn(toast, "error").mockReturnValue("");
  await act(async () => {
    ui.view().download.start({ title: "Video", media: [], source: { doc: live, time: 0 } });
  });
  ui.server.item = { ...ui.original, doc: { ...ui.original.doc, title: "Renamed" } };
  ui.server.film = { ...live, revision: "newer" };
  await ui.reply(
    Response.json({ error: "Changed", stale: { part: "film", current: "newer" } }, { status: 409 }),
  );
  expect(errors.mock.calls).toEqual([[en.item.staleWrite, { id: "stale-write" }]]);
  expect(ui.view().data?.doc.title).toBe("Renamed");
  expect(ui.view().live?.revision).toBe("newer");
});

for (const kind of ["split", "start"]) {
  test(`a stale owner drops the ${kind} and reloads both stores silently`, async () => {
    const { startFilm } = await import("../web/src/lib/clip-edit.ts");
    await using ui = await editor(`owner-${kind}`);
    const { id, dir, doc } = ui.original;
    const before = toast.getHistory().length;
    const saved = kind === "start" ? startFilm({ ...live, id, dir }, "raw.mp4") : await ui.split();
    ui.server.item = episode(id, "2026-12-22");
    ui.server.film = { ...live, revision: "replacement" };
    await ui.reply(
      Response.json(
        { error: "Replaced", stale: { part: "owner", current: "2026-12-22" } },
        { status: 409 },
      ),
    );
    expect(await saved).toBeUndefined();
    expect(ui.writes).toHaveLength(1);
    expect(await ui.writes[0]!.json()).toMatchObject({ ifMatch: { owner: doc.created } });
    expect(ui.view().data?.doc.created).toBe("2026-12-22");
    expect(ui.view().live?.revision).toBe("replacement");
    expect(toast.getHistory().length).toBe(before);
  });
}

// Regression: an edit begun on one video saved under whichever video held the id when it landed,
// which a matching film revision does not catch.
test("a caption begun before the video was replaced names the video it was begun on", async () => {
  const { addCaption, captionCommand } = await import("../web/src/lib/caption-edit.ts");
  const { saveCommand } = await import("../web/src/lib/clip-edit.ts");
  await using ui = await editor("replaced-caption");
  const before = toast.getHistory().length;
  const draft = addCaption(ui.view().live!, {}, 0, "Harbor");
  ui.server.item = episode(ui.original.id, "2026-12-22");
  await act(() => ui.store.refresh());
  expect(ui.view().live?.revision).toBe(draft.base.revision);
  const saved = saveCommand(draft.base, captionCommand(draft));
  await ui.reply(
    Response.json(
      { error: "Replaced", stale: { part: "owner", current: "2026-12-22" } },
      { status: 409 },
    ),
  );
  expect(await saved).toBeUndefined();
  expect(await ui.writes[0]!.json()).toMatchObject({
    ifMatch: { owner: ui.original.doc.created },
  });
  expect(ui.view().data?.doc.created).toBe("2026-12-22");
  expect(toast.getHistory().length).toBe(before);
});

test("a film stale split refreshes and warns without replay", async () => {
  await using ui = await editor("stale-split-film");
  using warnings = spyOn(toast, "warning").mockReturnValue("");
  await ui.split();
  ui.server.film = { ...live, revision: "agent" };
  await ui.reply(
    Response.json({ error: "Changed", stale: { part: "film", current: "agent" } }, { status: 409 }),
  );
  expect(ui.writes).toHaveLength(1);
  expect(ui.view().live?.revision).toBe("agent");
  expect(warnings.mock.calls.map(([message]) => message)).toEqual([en.render.stale]);
});

test("a plain 409 split surfaces its message and still reloads both stores", async () => {
  await using ui = await editor("stale-split-legacy");
  const before = toast.getHistory().length;
  await ui.split();
  ui.server.item = { ...ui.original, doc: { ...ui.original.doc, title: "Renamed" } };
  ui.server.film = { ...live, revision: "agent" };
  await ui.reply(Response.json({ error: "Changed" }, { status: 409 }));
  expect(ui.writes).toHaveLength(1);
  expect(ui.view().data?.doc.title).toBe("Renamed");
  expect(ui.view().live?.revision).toBe("agent");
  expect(toast.getHistory().slice(before)).toMatchObject([{ type: "error", title: "Changed" }]);
});

test("returning to a tab while a split saves cannot issue another split", async () => {
  await using ui = await editor("remount-split");
  await ui.split();
  await ui.show("second");
  const canEdit = ui.view().clips.canEdit;
  await ui.split();
  ui.server.film = { ...live, revision: "split" };
  await ui.reply(Response.json(ui.server.film));
  expect({ canEdit, writes: ui.writes.length, now: ui.view().clips.canEdit }).toEqual({
    canEdit: false,
    writes: 1,
    now: true,
  });
});

test("a synchronous pause failure during footage preparation releases the edit hold", async () => {
  const { useClipEditing } = await import("../web/src/components/editor/use-clip-editing.ts");
  const item = episode("prepare-failed");
  const { session, render, unmount } = await board(item);
  const file = { id: item.id, dir: item.dir, stamp: "1", name: "raw.mp4" };
  session.set("target", { start: 0 });
  const network = spyOn(globalThis, "fetch").mockResolvedValue(Response.json(live));

  const pause = spyOn(session.player, "pause").mockImplementation(() => {
    throw new Error("pause failed");
  });

  const seen: ReturnType<typeof useClipEditing>[] = [];

  function Editor() {
    seen.push(useClipEditing(item, undefined, file, false, noop));

    return null;
  }

  try {
    await render(createElement(Editor));
    await act(async () => {
      await expect(seen.at(-1)!.prepare!()).rejects.toThrow("pause failed");
    });
    expect(seen.at(-1)!.canEdit).toBe(true);
  } finally {
    pause.mockRestore();
    network.mockRestore();
    await unmount();
  }
});

test("preparing raw footage switches to the live film even if an agent edited after the save", async () => {
  const { useClipEditing } = await import("../web/src/components/editor/use-clip-editing.ts");
  const { filmStore } = await import("../web/src/lib/film-store.ts");
  const item = episode("late-footage");
  const { session, render, unmount } = await board(item);
  const file = { id: item.id, dir: item.dir, stamp: "1", name: "raw.mp4" };
  session.set("media", file.name);
  session.set("target", { start: 0 });
  const answer = Promise.withResolvers<Response>();

  const server = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") return answer.promise;

    if (String(input).includes("/api/item?")) return Response.json(item);

    return Response.json(String(input).includes("/source") ? live : { ...live, revision: "agent" });
  };

  using network = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(server, { preconnect: fetch.preconnect }),
  );

  const seen: ReturnType<typeof useClipEditing>[] = [];

  function Editor() {
    seen.push(useClipEditing(item, undefined, file, false, noop));

    return null;
  }

  try {
    await render(createElement(Editor));
    let prepared: Promise<{ media: string; revision: string }>;
    await act(async () => {
      prepared = seen.at(-1)!.prepare!();
    });
    expect(network.mock.calls.at(-1)?.[1]?.method).toBe("POST");
    await filmStore(item.id).refresh();
    await act(async () => {
      answer.resolve(Response.json({ ...live, revision: "saved" }));
      expect(await prepared).toEqual({ media: live.film.output, revision: "agent" });
    });
    expect(session.get("media")).toBe(live.film.output);
  } finally {
    await unmount();
  }
});

test("double Undo sends the seen entry once; a stale answer refreshes both stores and only notifies", async () => {
  await using ui = await editor("stale-undo");
  using errors = spyOn(toast, "error").mockReturnValue("");
  await act(async () => {
    ui.view().history.step("undo", ui.original.id);
    ui.view().history.step("undo", ui.original.id);
  });
  ui.server.item = {
    ...ui.original,
    revisions: { ...ui.original.revisions, history: "h2" },
  };
  ui.server.film = { ...live, revision: "newer" };
  await ui.reply(
    Response.json({ error: "Changed", stale: { part: "history", current: "h2" } }, { status: 409 }),
  );
  expect(await Promise.all(ui.writes.map((request) => request.json()))).toEqual([
    { ifMatch: { owner: ui.original.doc.created, history: "h1", film: "r1" }, entry: "rename" },
  ]);
  expect(ui.view().data?.revisions.history).toBe("h2");
  expect(ui.view().live?.revision).toBe("newer");
  expect(errors.mock.calls.map(([message]) => message)).toEqual([en.item.staleWrite]);
});

test("a delayed video Undo moves history but leaves a newer canvas save in the editor and session", async () => {
  await using ui = await editor("late-undo");
  await act(async () => ui.view().history.step("undo", ui.original.id));
  expect(ui.writes).toHaveLength(1);
  await act(async () => {
    await ui.store.acceptPlanning(ui.store.ticket(), { planning: savedAt(3), revision: "p3" });
  });

  const undone = {
    ...ui.original,
    history: { ...ui.original.history, cursor: 0 },
    doc: { ...ui.original.doc, title: "Before" },
  };

  ui.server.film = { ...live, revision: "undone" };
  await ui.reply(Response.json(undone));

  for (const item of [ui.view().data, ui.session.item]) {
    expect(item?.planning?.revision).toBe(3);
    expect(item?.history.cursor).toBe(0);
    expect(item?.doc.title).toBe("Before");
  }

  expect(ui.view().live?.revision).toBe("undone");
});

test("restoring a preview guards the live revision, not the earlier one on screen", async () => {
  await using ui = await editor("guard-restore");
  await act(async () => ui.session.set("previewId", earlier.id));
  expect(ui.view().live?.revision).toBe("old");
  let restored: Promise<boolean>;
  await act(async () => {
    restored = ui.view().history.restore(ui.original.id, earlier);
  });
  ui.server.film = { ...live, revision: "restored" };
  await ui.reply(Response.json(ui.original));
  expect(await restored!).toBe(true);
  expect(await ui.writes[0]!.json()).toEqual({
    versionId: earlier.id,
    ifMatch: { owner: ui.original.doc.created, history: "h1", film: "r1" },
  });
  expect(ui.view().live?.revision).toBe("old");
  expect(ui.view().canvas.data?.revision).toBe("restored");
});
