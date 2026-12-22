import { afterAll, beforeAll, expect, jest, spyOn, test } from "bun:test";

import { itemNotFoundMessage } from "../src/core/errors.ts";
import type { ItemDetail } from "../web/src/api.ts";
import { FreeLimitReached } from "../web/src/api/errors.ts";
import { flush, stubBrowser } from "./canvasReloadSupport.ts";
import { live } from "./canvasWindowFilmRow.ts";
import { episode } from "./editorTabsSupport.ts";
import { video } from "./itemPointerDragSupport.ts";

let restore: () => void;

let stores: typeof import("../web/src/lib/item-store.ts");

let client: typeof import("../web/src/api.ts");

beforeAll(async () => {
  restore = await stubBrowser();
  stores = await import("../web/src/lib/item-store.ts");
  client = await import("../web/src/api.ts");
});

afterAll(() => restore());

const book = (revision: number) => ({
  version: 1 as const,
  created: "2026-10-01",
  revision,
  drafts: [],
  versions: [],
});

function setup(id: string) {
  const initial = { ...episode(id), planning: book(1) };

  const saved = {
    ...initial,
    planning: book(2),
    revisions: { ...initial.revisions, planning: "p2" },
  };

  const store = stores.itemStore(id, initial);
  const network = spyOn(globalThis, "fetch");
  const requests: Array<ReturnType<typeof Promise.withResolvers<Response>>> = [];
  network.mockImplementation(
    Object.assign(
      () => {
        const request = Promise.withResolvers<Response>();
        requests.push(request);

        return request.promise;
      },
      { preconnect: fetch.preconnect },
    ),
  );

  async function reply(index: number, result: ItemDetail | Response) {
    requests[index]!.resolve(result instanceof Response ? result : Response.json(result));
    await flush();
  }

  return {
    store,
    requests,
    initial,
    saved,
    reply,
    [Symbol.dispose]: () => network.mockRestore(),
  };
}

test("expiring a missing item releases its write block for a recreated video", async () => {
  using view = setup("expired-missing");
  const { store } = view;
  const missing = store.refresh();
  view.requests[0]!.reject(new Error(itemNotFoundMessage(store.id)));
  await missing;
  expect(store.missing).toBe(true);
  store.expire();
  expect(store.missing).toBe(false);
  const recreated = episode(store.id, "2026-12-02");
  const reload = store.refresh();
  await view.reply(1, recreated);
  await reload;

  const owner = await stores.writeItem(store.id, {
    owns: ["item"],
    send: async (match) => match.owner,
  });

  expect(owner).toBe(recreated.doc.created);
});

test("workspace changes isolate same-id item details", () => {
  const id = "shared-item";
  stores.itemStore(id, episode(id));
  stores.resetItemStores();
  expect(stores.itemStore(id, episode(id, "2026-12-02")).data?.doc.created).toBe("2026-12-02");
});

test("workspace changes isolate same-id compositions", async () => {
  const { filmStore, resetFilmStores } = await import("../web/src/lib/film-store.ts");
  const old = filmStore("shared-film", live);
  resetFilmStores();
  expect(filmStore(old.id, null).data).toBeNull();
});

test.each(["initial", "cleared"])(
  "a film arriving before the %s item appears only once its owner returns",
  async (phase) => {
    const { EditorSession } = await import("../web/src/lib/editor-session.ts");
    const { FilmStore } = await import("../web/src/lib/film-store.ts");
    using view = setup(`${phase}-film`);
    const session = new EditorSession();

    if (phase === "cleared") session.rememberItem(view.initial);
    const film = new FilmStore(view.initial.id, live.revision);
    const stop = film.mirror(session);

    try {
      if (phase === "cleared") session.clearView();
      await view.reply(0, Response.json(live));
      expect(film.data?.revision).toBe(live.revision);
      expect(session.composition).toBeUndefined();
      session.rememberItem(view.initial);
      expect(session.composition?.revision).toBe(live.revision);
    } finally {
      stop();
    }
  },
);

test("a stale write notification identifies a film conflict after refreshing the item", async () => {
  using view = setup("stale-film");

  const result = stores.writeItem(view.initial.id, {
    owns: ["item"],
    send: (match) => client.api.updateItem(view.initial.id, { title: "New" }, match),
  });

  await view.reply(
    0,
    Response.json({ error: "Changed", stale: { part: "film", current: "new" } }, { status: 409 }),
  );
  view.requests[1]!.resolve(Response.json(view.initial));
  await expect(result).rejects.toBeInstanceOf(stores.StaleWrite);
  await expect(result).rejects.toMatchObject({ part: "film" });
});

test("a planning acknowledgement losing to an older GET waits for the saved book", async () => {
  using view = setup("plan-ack");
  const { store, initial, saved } = view;
  const reading = store.refresh();
  const ticket = store.ticket();
  await view.reply(0, initial);
  await reading;
  let done = false;

  const write = store
    .acceptPlanning(ticket, { planning: saved.planning, revision: "p2" })
    .then(() => {
      done = true;
    });

  await flush();
  expect(done).toBe(false);
  await view.reply(1, saved);
  await write;
  expect(store.data?.planning?.revision).toBe(2);
  expect(store.ifMatch(["planning"]).planning).toBe("p2");
});

test("a stale retry cannot use the GET started before rejection", async () => {
  using view = setup("after-stale");
  const { store, initial } = view;
  const reading = store.refresh();
  const seen: (string | undefined)[] = [];

  const write = stores.writeItem(initial.id, {
    owns: ["item"],
    send: (match) => {
      seen.push(match.item);

      return client.api.updateItem(initial.id, { title: "New" }, match);
    },
    onStale: () => "retry",
  });

  await view.reply(
    1,
    Response.json({ error: "Changed", stale: { part: "item", current: "newer" } }, { status: 409 }),
  );
  await view.reply(0, initial);
  expect(seen).toHaveLength(1);
  const latest = { ...initial, revisions: { ...initial.revisions, item: "newer" } };
  await view.reply(2, latest);
  expect(seen).toEqual([initial.revisions.item, "newer"]);
  await view.reply(3, { ...latest, doc: { ...latest.doc, title: "New" } });
  await Promise.all([reading, write]);
  expect(store.data?.doc.title).toBe("New");
});

test("an expanded item-write answer never publishes planning", async () => {
  using view = setup("only-owned");
  const { store, initial, saved } = view;
  const ticket = store.ticket();
  await stores.writeItem(initial.id, {
    owns: ["item"],
    send: async () => ({ ...initial, doc: { ...initial.doc, title: "Saved" }, planning: book(0) }),
  });
  expect(store.data?.planning?.revision).toBe(1);
  await store.acceptPlanning(ticket, { planning: saved.planning, revision: "p2" });
  expect(store.data?.doc.title).toBe("Saved");
  expect(store.data?.planning?.revision).toBe(2);
  expect(view.requests).toHaveLength(0);
});

test("a write landing as an expired tab reopens waits past the pre-write GET", async () => {
  using view = setup("Old");
  const { initial, store } = view;

  const saved = {
    ...initial,
    doc: { ...initial.doc, title: "New" },
    revisions: { ...initial.revisions, item: "new" },
  };

  const write = stores.writeItem(initial.id, {
    owns: ["item"],
    send: (match) => client.api.updateItem(initial.id, { title: "New" }, match),
  });

  store.expire();
  const reading = store.refresh();
  await view.reply(0, saved);
  await view.reply(1, initial);
  expect(store.dirty).toBe(true);
  await view.reply(2, saved);
  await Promise.all([reading, write]);
  expect(store.data?.doc.title).toBe("New");
  expect(store.dirty).toBe(false);
});

test("a board-only write advances the summary's owned revision without loading the editor", async () => {
  const summary = { ...video, id: "summary-only" };
  const store = stores.itemStore(summary.id, summary);
  const item = episode(summary.id, summary.created);
  using reads = spyOn(client.api, "item").mockResolvedValue(item);

  const saved = await stores.writeItem(summary.id, {
    owns: ["item"],
    send: async () => item,
  });

  expect(saved?.id).toBe(summary.id);
  expect(store.ifMatch(["item"])).toEqual({
    owner: summary.created ?? "",
    item: item.revisions.item,
  });
  expect(reads).not.toHaveBeenCalled();
});

for (const replaced of [true, false]) {
  test(`an upload response for ${replaced ? "a replacement" : "an old owner"} cannot acknowledge the current owner's write`, async () => {
    using view = setup(`upload-owner-${replaced}`);
    const { initial, store } = view;
    const other = episode(initial.id, replaced ? "2026-10-02" : "2026-09-30");
    const current = replaced ? other : initial;
    const before = store.ticket();

    const result = await stores.writeItem(initial.id, {
      owns: ["files"],
      send: async () => ({ item: other, added: ["references/logo.png"] }),
      accept: (upload) => upload.item,
    });

    if (replaced || view.requests.length) await view.reply(0, current);
    expect(result).toBeUndefined();
    expect(store.data?.doc.created).toBe(current.doc.created);
    expect(store.current(before)).toBe(!replaced);
  });
}

test("replacing the owner drops the old answer and the write's callback", async () => {
  using view = setup("new-owner");
  const { initial, store } = view;
  let called = false;

  const write = stores.writeItem(initial.id, {
    owns: ["item"],
    send: (match) => client.api.updateItem(initial.id, { title: "Old" }, match),
    accept: (result) => {
      called = true;

      return result;
    },
  });

  const reading = store.refresh();
  await view.reply(1, episode(initial.id, "other"));
  await reading;
  await view.reply(0, initial);
  expect(await write).toBeUndefined();
  expect(called).toBe(false);
  expect(store.data?.doc.created).toBe("other");
});

test("replacing the owner does not swallow a free-limit refusal", async () => {
  using view = setup("owner-limit");
  const { initial, store } = view;

  const write = stores.writeItem(initial.id, {
    owns: ["item", "run"],
    send: () => client.api.requestEdit(initial.id, { body: "Try blue", agent: "claude" }),
  });

  const reading = store.refresh();
  await view.reply(1, episode(initial.id, "other"));
  await reading;
  view.requests[0]!.resolve(Response.json({ error: "Limit reached" }, { status: 402 }));
  await expect(write).rejects.toBeInstanceOf(FreeLimitReached);
  expect(store.data?.doc.created).toBe("other");
});

test("a late chat failure reaches the caller without updating the replacement owner's run", async () => {
  const { sendRequest } = await import("../web/src/components/editor/request-send.ts");
  using view = setup("owner-chat");
  let updates = 0;

  const write = sendRequest(view.initial, { body: "Try blue", agent: "claude" }, undefined, () => {
    updates++;
  });

  await flush();
  const reading = view.store.refresh();
  await view.reply(1, episode(view.initial.id, "other"));
  await reading;
  const before = updates;
  view.requests[0]!.reject(new Error("offline"));
  await expect(write).rejects.toThrow("offline");
  expect(updates).toBe(before);
});

test("a read skipped by a write stays dirty and converges through one serial trailing GET", async () => {
  using view = setup("trailing-read");
  const { store, initial, saved } = view;
  const reading = store.refresh();
  await store.acceptPlanning(store.ticket(), { planning: saved.planning, revision: "p2" });
  await view.reply(0, initial);
  expect(store.data?.planning?.revision).toBe(2);
  expect(store.dirty).toBe(true);
  expect(view.requests).toHaveLength(2);
  const other = [store.settled(), store.refresh(), store.refresh()];
  expect(view.requests).toHaveLength(2);
  await view.reply(1, saved);
  expect(view.requests).toHaveLength(3);
  await view.reply(2, { ...initial, planning: book(0) });
  await Promise.all([...other, reading]);
  expect(store.data?.planning?.revision).toBe(0);
  expect(store.dirty).toBe(false);
});

test("a hung reconciliation cannot leave dependent actions waiting or claim clean state", async () => {
  using view = setup("hung");
  jest.useFakeTimers();

  try {
    let error: unknown;
    void view.store.refresh().catch((cause) => {
      error = cause;
    });
    jest.advanceTimersByTime(15000);
    await flush();
    expect(error).toBeInstanceOf(stores.StoreUncertain);
    expect(view.store.dirty).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});
