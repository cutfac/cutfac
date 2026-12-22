import { expect, spyOn, test } from "bun:test";

import { createElement, Fragment } from "react";
import { toast } from "sonner";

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

const choices = {
  approve: (actions: RequestActions) => actions.approve(feedback),
  restore: (actions: RequestActions) => actions.restore(feedback),
  pick: (actions: RequestActions) => actions.pick(feedback, version),
  applyPart: (actions: RequestActions) =>
    actions.applyPart(feedback, version, { revision: "preview" }),
  backTo: (actions: RequestActions) => actions.backTo(feedback, version),
};

async function editor(id: string, stale = false) {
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
  let revision = "rev-1";

  const respond = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://board");

    if (url.pathname === "/api/item/composition") return Response.json({ ...live, revision });

    if (!init?.method) return Response.json(item);
    writes.push(new Request(url, init));

    if (stale && writes.length === 1) {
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
    using view = await editor(id);

    const films = filmStore(
      id,
      name === "approve" ? undefined : { ...live, revision: name === "restore" ? "old" : "rev-1" },
    );

    if (name === "restore") films.reload();
    await choose(view.actions);
    await flush();
    expect(await view.writes[0]!.json()).toMatchObject({
      ifMatch: { film: name === "applyPart" ? "preview" : "rev-1" },
    });
    expect(view.store.data?.revisions.item).toBe("decided");
    expect(films.data?.revision).toBe("saved");
  });
}

for (const name of ["pick", "backTo"] as const) {
  test(`a stale chat ${name} reloads the live revision for the next user attempt`, async () => {
    const { filmStore } = await import("../web/src/lib/film-store.ts");
    const id = `chat-stale-${name}`;
    using view = await editor(id, true);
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
