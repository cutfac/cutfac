import { expect, spyOn, test } from "bun:test";

import { Schema } from "effect";
import { createElement, Fragment } from "react";
import { toast } from "sonner";

import { NO_REVISION } from "../src/core/itemRevision.ts";
import type { RequestActions } from "../web/src/components/editor/request-actions.ts";
import { en } from "../web/src/i18n/en.tsx";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { itemWith, request } from "./boardRequests.ts";
import { flush } from "./canvasReloadSupport.ts";
import { installFakeWindow } from "./canvasWindowDom.ts";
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

const decodeWrite = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      ifMatch: Schema.optional(Schema.Struct({ film: Schema.optional(Schema.String) })),
    }),
  ),
);

const choices = {
  approve: (actions: RequestActions) => actions.approve(feedback),
  pick: (actions: RequestActions) => actions.pick(feedback, version),
  applyPart: (actions: RequestActions) =>
    actions.applyPart(feedback, version, { revision: "preview" }),
  backTo: (actions: RequestActions) => actions.backTo(feedback, version),
};

async function editor(id: string, options: { stale?: boolean; film?: string | null } = {}) {
  const { Chat } = await import("../web/src/components/editor/chat.tsx");
  const { itemStore } = await import("../web/src/lib/item-store.ts");
  const cards = await import("../web/src/components/editor/request.tsx");
  using card = spyOn(cards, "Request").mockImplementation(() => createElement(Fragment));
  const item = itemWith([feedback], { id, media: [raw] });
  const store = itemStore(id, item);
  const session = new EditorSession();
  session.rememberItem(item);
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
        onApplied: noop,
      }),
    ),
  );
  const writes: Request[] = [];
  let revision = options.film === undefined ? "rev-1" : options.film;

  const respond = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://board");

    if (url.pathname === "/api/item/composition")
      return Response.json(revision === null ? null : { ...live, revision });

    if (!init?.method) return Response.json(item);
    const write = new Request(url, init);
    writes.push(write);

    const { ifMatch } = decodeWrite(await write.clone().text());
    const current = revision ?? NO_REVISION;

    if (ifMatch?.film !== undefined && ifMatch.film !== current)
      return Response.json(
        { error: "The composition changed.", stale: { part: "film", current } },
        { status: 409 },
      );

    if (options.stale && writes.length === 1) {
      revision = "agent";

      return Response.json(
        { error: "Changed", stale: { part: "film", current: revision } },
        { status: 409 },
      );
    }

    revision = "saved";

    return Response.json({ ...item, revisions: { ...item.revisions, item: "decided" } });
  };

  const network = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: fetch.preconnect }),
  );

  return {
    store,
    writes,
    actions: card.mock.calls.at(-1)![0].actions,
    [Symbol.dispose]: () => network.mockRestore(),
  };
}

for (const [name, choose] of Object.entries(choices)) {
  test(`chat ${name} while viewing raw footage guards the live film and refreshes it on success`, async () => {
    const { filmStore } = await import("../web/src/lib/film-store.ts");
    const id = `chat-film-${name}`;
    const revision = name === "applyPart" ? "preview" : "rev-1";
    using view = await editor(id, { film: revision });
    const films = filmStore(id, { ...live, revision });

    await choose(view.actions);
    await flush();
    expect(await view.writes[0]!.json()).toMatchObject({ ifMatch: { film: revision } });
    expect(view.store.data?.revisions.item).toBe("decided");
    expect(films.data?.revision).toBe("saved");
  });
}

test("a chat restore over a dirty unseen film refuses the stale revision and refreshes it", async () => {
  const { filmStore } = await import("../web/src/lib/film-store.ts");
  const id = "chat-film-dirty-restore";
  using view = await editor(id);
  using errors = spyOn(toast, "error").mockReturnValue("");
  const films = filmStore(id, { ...live, revision: "old" });

  films.reload();
  await view.actions.restore(feedback);
  await flush();
  expect(await view.writes[0]!.json()).toMatchObject({ ifMatch: { film: "old" } });
  expect(errors.mock.calls.map(([message]) => message)).toEqual([en.item.staleWrite]);
  expect(films.data?.revision).toBe("rev-1");
});

test("a chat restore with no live film guards the absent revision", async () => {
  const { filmStore } = await import("../web/src/lib/film-store.ts");
  const id = "chat-film-none";
  using view = await editor(id, { film: null });
  const films = filmStore(id, null);

  expect(films.data).toBeNull();
  await view.actions.restore(feedback);
  await flush();
  expect(await view.writes[0]!.json()).toMatchObject({ ifMatch: { film: "none" } });
});

test("a chat restore waits for a pending first film load and guards the revision it reads", async () => {
  const { filmStore } = await import("../web/src/lib/film-store.ts");
  const id = "chat-film-pending";
  using view = await editor(id);
  const films = filmStore(id);

  expect(films.data).toBeUndefined();
  await view.actions.restore(feedback);
  await flush();
  expect(await view.writes[0]!.json()).toMatchObject({ ifMatch: { film: "rev-1" } });
  expect(films.data?.revision).toBe("saved");
});

for (const name of ["pick", "backTo"] as const) {
  test(`a stale chat ${name} reloads the live revision for the next user attempt`, async () => {
    const { filmStore } = await import("../web/src/lib/film-store.ts");
    const id = `chat-stale-${name}`;
    using view = await editor(id, { stale: true });
    using errors = spyOn(toast, "error").mockReturnValue("");
    const films = filmStore(id, { ...live, revision: "rev-1" });
    await choices[name](view.actions);
    await flush();
    expect(view.writes).toHaveLength(1);
    expect(errors.mock.calls.map(([message]) => message)).toEqual([en.item.staleWrite]);
    expect(films.data?.revision).toBe("agent");
    await choices[name](view.actions);
    expect(await view.writes[1]!.json()).toMatchObject({ ifMatch: { film: "agent" } });
  });
}
