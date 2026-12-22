import { expect, mock, spyOn, test } from "bun:test";

import { Schema } from "effect";
import { createElement, Fragment, useLayoutEffect } from "react";
import { toast } from "sonner";

import { NO_REVISION } from "../src/core/itemRevision.ts";
import type { PartPreview } from "../src/core/variantMergeSchema.ts";
import type { ItemDetail } from "../web/src/api.ts";
import type { RequestActions } from "../web/src/components/editor/request-actions.ts";
import type { VersionPart } from "../web/src/components/editor/version-part.tsx";
import { en } from "../web/src/i18n/en.tsx";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { itemWith, request } from "./boardRequests.ts";
import { flush, settle } from "./canvasReloadSupport.ts";
import { board, installFakeWindow } from "./canvasWindowDom.ts";
import { live, noop } from "./canvasWindowFilmRow.ts";
import { renderEnglish } from "./renderEnglish.ts";

installFakeWindow();

const feedback = request("edit", 1, { media: live.film.output });

const raw = { kind: "video", name: "raw.mp4", size: 1, mtime: 1 } as const;

const version = {
  id: "before",
  file: "edits/before.mp4",
  media: live.film.output,
  at: feedback.at,
  size: 1,
  label: "Before",
};

function preview(revision: string, conflict = false): PartPreview {
  return {
    status: "ready",
    revision,
    film: { ...live, revision: "merged" },
    base: "base",
    baseFrom: "variant",
    range: { from: 0, until: 15 },
    rangeFrom: "request",
    items: conflict
      ? [{ id: "shot", kind: "edge", part: "shot", scene: "door", choice: "mine" }]
      : [],
    taken: 1,
    outside: 0,
    changes: [],
    cuts: [],
  };
}

const decodeWrite = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      ifMatch: Schema.Struct({
        film: Schema.optional(Schema.String),
        item: Schema.optional(Schema.String),
      }),
    }),
  ),
);

const choices = {
  approve: (actions: RequestActions) => actions.approve(feedback),
  pick: (actions: RequestActions) => actions.pick(feedback, version),
  backTo: (actions: RequestActions) => actions.backTo(feedback, version),
};

interface Server {
  item: ItemDetail;
  film: string | null;
  beforeRead?: () => Promise<void>;
  preview?: PartPreview | Promise<PartPreview>;
}

async function editor(seen: string | null | undefined) {
  const { Chat } = await import("../web/src/components/editor/chat.tsx");
  const { useVersionPart } = await import("../web/src/components/editor/version-part.tsx");
  const { itemStore } = await import("../web/src/lib/item-store.ts");
  const { filmStore } = await import("../web/src/lib/film-store.ts");
  const cards = await import("../web/src/components/editor/request.tsx");
  using card = spyOn(cards, "Request").mockImplementation(() => createElement(Fragment));
  const id = `chat-${crypto.randomUUID()}`;
  const item = itemWith([feedback], { id, media: [raw] });
  const store = itemStore(id, item);
  const films = filmStore(id, seen == null ? seen : { ...live, revision: seen });
  const opened = await board(item);
  const { session } = opened;
  const applied = mock(noop);
  session.set("media", raw.name);
  renderEnglish(
    createElement(
      EditorContext,
      { value: session },
      createElement(Chat, {
        item,
        film: undefined,
        media: raw,
        run: session.getRun(),
        agent: "claude",
        statuses: undefined,
        picks: { claude: {}, codex: {}, opencode: {}, queue: {} },
        reuse: { current: null },
        inputRef: { current: null },
        onAgent: noop,
        onRun: noop,
        onShow: noop,
        onRetarget: noop,
        onCompare: noop,
        onApplied: applied,
      }),
    ),
  );
  const actions = card.mock.calls.at(-1)![0].actions;
  const writes: Request[] = [];
  const server: Server = { item, film: seen === undefined ? "rev-1" : seen };

  const respond = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://board");

    if (url.pathname === "/api/item/composition") {
      if (server.beforeRead) await server.beforeRead();

      return Response.json(server.film === null ? null : { ...live, revision: server.film });
    }

    if (url.pathname === "/api/item/edit/merge/preview") return Response.json(await server.preview);

    if (!init?.method) return Response.json(server.item);
    const write = new Request(url, init);
    writes.push(write);

    const { ifMatch } = decodeWrite(await write.clone().text());
    const current = server.film ?? NO_REVISION;

    if (ifMatch.item !== undefined && ifMatch.item !== server.item.revisions.item)
      return Response.json(
        { error: "Changed", stale: { part: "item", current: server.item.revisions.item } },
        { status: 409 },
      );

    if (ifMatch.film !== undefined && ifMatch.film !== current)
      return Response.json(
        { error: "The composition changed.", stale: { part: "film", current } },
        { status: 409 },
      );

    server.film = "saved";

    return Response.json({ ...item, revisions: { ...item.revisions, item: "decided" } });
  };

  const network = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: fetch.preconnect }),
  );

  let part: VersionPart;
  let unmirror: (() => void) | undefined;

  function Parts() {
    const current = useVersionPart(feedback, actions);
    useLayoutEffect(() => {
      part = current;
    });

    return null;
  }

  return {
    store,
    films,
    session,
    server,
    writes,
    applied,
    actions,
    part: () => part,
    async mountParts(mirror = false) {
      if (mirror) {
        unmirror = films.mirror(session);
        await films.settled();
      }

      await opened.render(createElement(Parts));
    },
    async [Symbol.asyncDispose]() {
      unmirror?.();
      await opened.unmount();
      network.mockRestore();
    },
  };
}

for (const [name, choose] of Object.entries(choices)) {
  test(`chat ${name} while viewing raw footage guards the live film and refreshes it on success`, async () => {
    await using view = await editor("rev-1");

    await choose(view.actions);
    await flush();
    expect(await view.writes[0]!.json()).toMatchObject({ ifMatch: { film: "rev-1" } });
    expect(view.store.data?.revisions.item).toBe("decided");
    expect(view.films.data?.revision).toBe("saved");
  });
}

test("a chat restore over a dirty unseen film refuses the stale revision and refreshes it", async () => {
  await using view = await editor("old");
  using errors = spyOn(toast, "error").mockReturnValue("");
  using success = spyOn(toast, "success").mockReturnValue("");

  view.server.film = "rev-1";
  view.films.reload();
  await view.actions.restore(feedback);
  await flush();
  expect(await view.writes[0]!.json()).toMatchObject({ ifMatch: { film: "old" } });
  expect(errors.mock.calls.map(([message]) => message)).toEqual([en.item.staleWrite]);
  expect(success).not.toHaveBeenCalled();
  expect(view.films.data?.revision).toBe("rev-1");
});

test("a chat restore with no live film guards the absent revision", async () => {
  await using view = await editor(null);
  using success = spyOn(toast, "success").mockReturnValue("");

  expect(view.films.data).toBeNull();
  await view.actions.restore(feedback);
  await flush();
  expect(await view.writes[0]!.json()).toMatchObject({ ifMatch: { film: "none" } });
  expect(success).toHaveBeenCalledTimes(1);
});

test("a chat restore waits for a pending first film load and guards the revision it reads", async () => {
  await using view = await editor(undefined);
  using success = spyOn(toast, "success").mockReturnValue("");

  expect(view.films.data).toBeUndefined();
  await view.actions.restore(feedback);
  await flush();
  expect(await view.writes[0]!.json()).toMatchObject({ ifMatch: { film: "rev-1" } });
  expect(view.films.data?.revision).toBe("saved");
  expect(success).toHaveBeenCalledTimes(1);
});

for (const name of ["pick", "backTo"] as const) {
  test(`a stale chat ${name} reloads the live revision for the next user attempt`, async () => {
    await using view = await editor("rev-1");
    using errors = spyOn(toast, "error").mockReturnValue("");
    view.server.film = "agent";
    await choices[name](view.actions);
    await flush();
    expect(view.writes).toHaveLength(1);
    expect(errors.mock.calls.map(([message]) => message)).toEqual([en.item.staleWrite]);
    expect(view.films.data?.revision).toBe("agent");
    await choices[name](view.actions);
    expect(await view.writes[1]!.json()).toMatchObject({ ifMatch: { film: "agent" } });
  });
}

for (const phase of ["initial load", "success", "stale write"]) {
  test(`a replacement owner during the ${phase} film read receives no old restore or notice`, async () => {
    await using view = await editor(phase === "initial load" ? undefined : "rev-1");
    using success = spyOn(toast, "success").mockReturnValue("");
    using errors = spyOn(toast, "error").mockReturnValue("");
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    view.server.beforeRead = () => {
      reading.resolve();

      return release.promise;
    };

    if (phase === "stale write") view.server.film = "agent";
    const pending = view.actions.restore(feedback);
    await reading.promise;
    const { item } = view.server;
    view.server.item = { ...item, doc: { ...item.doc, created: "2026-12-22" } };
    await view.store.refresh();
    view.session.rememberItem(view.server.item);
    release.resolve();
    await pending;

    expect(view.writes).toHaveLength(phase === "initial load" ? 0 : 1);
    expect(view.applied).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
  });
}

test("applying a part guards the live variant independently of the preview baseline", async () => {
  await using view = await editor("variant-rev");
  using errors = spyOn(toast, "error").mockReturnValue("");
  await view.actions.applyPart(feedback, version, { revision: "baseline-rev" });

  expect(await view.writes[0]!.json()).toMatchObject({
    revision: "baseline-rev",
    ifMatch: { film: "variant-rev" },
  });
  expect(view.applied).toHaveBeenCalledTimes(1);
  expect(view.films.data?.revision).toBe("saved");
  expect(errors).not.toHaveBeenCalled();
});

test("a direct partial apply refuses a preview newer than the displayed film", async () => {
  const { StaleWrite } = await import("../web/src/lib/item-store.ts");
  await using view = await editor("rev-1");
  using errors = spyOn(toast, "error").mockReturnValue("");
  view.server.film = "rev-2";
  view.films.reload();
  await expect(
    view.actions.applyPart(feedback, version, { revision: "rev-2" }),
  ).rejects.toBeInstanceOf(StaleWrite);
  expect(view.applied).not.toHaveBeenCalled();
  expect(errors.mock.calls.map(([message]) => message)).toEqual([en.item.staleWrite]);
});

test("a conflict-free preview cannot adopt a film reloaded after the user chose Take", async () => {
  await using view = await editor("rev-1");
  using errors = spyOn(toast, "error").mockReturnValue("");
  await view.mountParts();
  const pending = Promise.withResolvers<PartPreview>();
  view.server.preview = pending.promise;
  view.server.film = "rev-2";
  await settle(() => {
    view.films.reload();
    view.part().take(version);
  });
  expect(view.films.data?.revision).toBe("rev-2");
  await settle(() => pending.resolve(preview("rev-2")));

  expect(await view.writes[0]!.json()).toMatchObject({
    revision: "rev-2",
    ifMatch: { film: "rev-1" },
  });
  expect(view.applied).not.toHaveBeenCalled();
  expect(view.part().state.status).toBe("idle");
  expect(errors.mock.calls.map(([message]) => message)).toEqual([en.item.staleWrite]);
});

test("taking a conflict-free part over a saved variant applies its distinct baseline", async () => {
  await using view = await editor("variant-rev");
  using errors = spyOn(toast, "error").mockReturnValue("");
  await view.mountParts();
  view.server.preview = preview("baseline-rev");
  await settle(() => view.part().take(version));

  expect(await view.writes[0]!.json()).toEqual({
    feedbackId: feedback.id,
    variantId: version.id,
    revision: "baseline-rev",
    ifMatch: { film: "variant-rev", item: "item", owner: "" },
  });
  expect(view.applied).toHaveBeenCalledTimes(1);
  expect(errors).not.toHaveBeenCalled();
});

test("changing a choice and splitting keeps the film shown before the store's first read", async () => {
  await using view = await editor(undefined);
  using errors = spyOn(toast, "error").mockReturnValue("");
  view.session.rememberComposition({ ...live, revision: "rev-1" });
  await view.mountParts();
  view.server.film = "rev-2";
  view.server.preview = preview("rev-2", true);
  await settle(() => view.part().take(version));
  await view.films.refresh();
  await settle(() => view.part().choose("shot", "theirs"));
  await settle(() => view.part().split());

  expect(await view.writes[0]!.json()).toMatchObject({
    revision: "rev-2",
    choices: { shot: "theirs" },
    split: true,
    ifMatch: { film: "rev-1" },
  });
  expect(errors.mock.calls.map(([message]) => message)).toEqual([en.item.staleWrite]);
});

for (const part of ["film", "item"]) {
  test(`an interactive merge reports one stale ${part} notice and settles its preview`, async () => {
    await using view = await editor("variant-rev");
    using errors = spyOn(toast, "error").mockReturnValue("");
    await view.mountParts(true);
    view.server.preview = preview(part === "film" ? "variant-rev" : "baseline-rev", true);
    await settle(() => view.part().take(version));
    expect(view.part().state.status).toBe("choosing");

    if (part === "film") view.server.film = "agent";
    else {
      const { item } = view.server;
      view.server.item = { ...item, revisions: { ...item.revisions, item: "newer" } };
    }

    await settle(() => (part === "film" ? view.part().apply() : view.part().split()));
    expect(errors.mock.calls.map(([message]) => message)).toEqual([en.item.staleWrite]);
    expect(view.applied).not.toHaveBeenCalled();

    if (part === "film") {
      expect(view.session.get("mergeFilm")).toBeUndefined();
      expect(view.part().state.status).toBe("idle");
    } else {
      expect(view.session.get("mergeFilm")?.revision).toBe("merged");
      expect(view.part().state).toMatchObject({ status: "choosing", busy: false });
      expect(await view.writes[0]!.json()).toMatchObject({
        revision: "baseline-rev",
        choices: { shot: "mine" },
        split: true,
        ifMatch: { film: "variant-rev" },
      });
    }
  });
}
