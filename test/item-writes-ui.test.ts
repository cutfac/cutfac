import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { Match } from "effect";
import { act, createElement, Fragment, useLayoutEffect, type PropsWithChildren } from "react";
import { toast } from "sonner";

import type { ItemDetail } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { request } from "./boardRequests.ts";
import { restoreEditorDragHost, setupEditorDragHost } from "./editorDragSupport.ts";
import { episode } from "./editorTabsSupport.ts";
import { Host, mount, noop, pointer, video } from "./itemPointerDragSupport.ts";
import "./renderEnglish.ts";

class Feed extends EventTarget {
  static active: Feed;
  constructor() {
    super();
    Feed.active = this;
  }
  close() {}
}

const { EventSource } = globalThis;

beforeAll(async () => {
  await setupEditorDragHost();
  Object.assign(globalThis, { EventSource: Feed });
  Object.assign(document, {
    createTextNode: (value: string) => Object.assign(new Host("#text"), { value }),
  });
});

afterAll(() => {
  restoreEditorDragHost();
  Object.assign(globalThis, { EventSource });
});

const reference = {
  name: "logo.png",
  path: "references/logo.png",
  size: 14,
  mtime: 77,
  dir: false,
};

const original = (id: string) => {
  const item = episode(id);

  return {
    ...item,
    revisions: { item: "i1", planning: "p1", history: "h1", kept: "k1" },
    references: [reference],
    planning: {
      version: 1 as const,
      created: item.doc.created!,
      revision: 2,
      versions: [],
      drafts: [],
    },
    doc: { ...item.doc, title: "Before", sources: [{ path: "brief.txt" }] },
  };
};

const stale = (part = "item", current = "i2") =>
  Response.json({ error: "Changed", stale: { part, current } }, { status: 409 });

const waiting = (id: string, index: number) => request(id, index, { waiting: "claude" });

async function editor(id: string, queue: string[] = []) {
  const { useItemStore } = await import("../web/src/lib/item-store.ts");
  const { Chat } = await import("../web/src/components/editor/chat.tsx");
  const scroll = await import("../web/src/components/ui/message-scroller.tsx");

  const layout = (
    [
      "MessageScroller",
      "MessageScrollerViewport",
      "MessageScrollerContent",
      "MessageScrollerItem",
    ] as const
  ).map((part) =>
    spyOn(scroll, part).mockImplementation(({ children }: PropsWithChildren) =>
      createElement(Fragment, null, children),
    ),
  );

  const { Details } = await import("../web/src/components/editor/details.tsx");
  const { RenameField } = await import("../web/src/components/rename-field.tsx");
  const { Toolbar } = await import("../web/src/components/editor/item-toolbar.tsx");
  const { useKeptChange } = await import("../web/src/components/editor/kept-chips.tsx");

  const { ReferenceStrip, useAttachments } =
    await import("../web/src/components/editor/attachments.tsx");

  const { sendRequest } = await import("../web/src/components/editor/request-send.ts");
  const select = await import("../web/src/components/ui/select.tsx");
  const status = spyOn(select, "Select").mockImplementation(() => createElement(Fragment));
  const network = spyOn(globalThis, "fetch");
  const session = new EditorSession();
  const base = original(id);
  const initial = { ...base, doc: { ...base.doc, feedback: queue.map(waiting) } };
  let server: ItemDetail = initial;
  const writes: RequestInit[] = [];
  const answer = Promise.withResolvers<Response>();

  const fetchItem = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!init?.method) return Response.json(String(input).includes("/api/item?") ? server : []);
    writes.push(init);

    return writes.length === 1 ? answer.promise : Response.json(server);
  };

  network.mockImplementation(Object.assign(fetchItem, { preconnect: fetch.preconnect }));

  let shown: ItemDetail | undefined;
  let begin: () => void;
  const board = await mount();
  const { host } = board;
  const sidebar = id.startsWith("sidebar-title");

  function Editor() {
    const { data: item } = useItemStore(id, session);
    const files = useAttachments(id);
    useLayoutEffect(() => {
      shown = item;

      if (!item) return;

      if (id === "late-chat")
        begin = () =>
          void sendRequest(item, { body: "Try blue", agent: "claude" }, undefined, noop);

      if (id === "late-upload")
        begin = () => files.add([{ file: new File(["logo"], "logo.png"), path: "logo.png" }]);

      if (id === "late-status")
        begin = () => {
          const change = status.mock.calls.at(-1)?.[0].onValueChange;
          // SAFETY: The status handler only reads the selected value.
          change?.("done", {} as never);
        };
    });

    if (!item || id === "late-chat" || id === "late-upload") return null;

    if (queue.length)
      return createElement(Chat, {
        item,
        film: undefined,
        media: undefined,
        run: session.getRun(),
        agent: "claude",
        statuses: undefined,
        picks: { claude: {}, codex: {}, opencode: {}, antigravity: {}, queue: {} },
        reuse: { current: null },
        inputRef: { current: null },
        onAgent: noop,
        onRun: noop,
        onShow: noop,
        onRetarget: noop,
        onCompare: noop,
        onApplied: noop,
      });

    if (id === "late-kept") return createElement(Pin, { item });

    if (id === "delayed-remove")
      return createElement(ReferenceStrip, {
        item,
        onAttach: noop,
        onDetach: () => noop,
        onPreview: noop,
      });

    if (id === "late-status") {
      return createElement(Toolbar, {
        item,
        media: undefined,
        live: undefined,
        running: false,
        editing: false,
        locked: false,
        planning: false,
        agent: undefined,
        asking: undefined,
        versions: false,
        onEdit: noop,
        onVersions: noop,
        onShortcuts: noop,
      });
    }

    if (sidebar)
      return createElement(RenameField, {
        item: {
          ...video,
          id,
          title: item.doc.title,
          created: item.doc.created!,
          revision: item.revisions.item,
        },
      });

    return createElement(Details, { item });
  }

  function Pin(props: { item: ItemDetail }) {
    const change = useKeptChange(props);
    useLayoutEffect(() => {
      begin = () => void change({ add: pointer });
    });

    return null;
  }

  await board.show(createElement(EditorContext, { value: session }, createElement(Editor)));

  const field = () =>
    host.querySelector(sidebar ? `[aria-label="${en.item.title}"]` : '[id="item-title"]')!;

  const click = (label: string) =>
    host.dispatch(
      new Event("click", { bubbles: true }),
      host.querySelector(`[aria-label="${label}"]`)!,
    );

  return {
    session,
    initial,
    writes,
    field,
    click,
    button(name: string) {
      const target = host
        .querySelectorAll('[data-slot="button"]')
        .find(
          (node) =>
            ("textContent" in node && node.textContent === name) ||
            node.children.some((child) => child.value === name),
        );

      expect(target, name).toBeDefined();

      return host.dispatch(new Event("click", { bubbles: true }), target!);
    },
    message: () => host.querySelector(`[aria-label="${en.composer.request}"]`),
    shown: () => shown,
    begin: () => act(async () => begin()),
    async type(title = field()) {
      if (title.tagName === "INPUT") Object.assign(title, { type: "text" });
      Object.assign(title, { selectionStart: 0, selectionEnd: 0 });
      await host.dispatch(new Event("focusin", { bubbles: true }), title);
      title.value = "My draft";
      await host.dispatch(new Event("keydown", { bubbles: true }), title, {
        key: "t",
        keyCode: 84,
        isComposing: false,
      });
    },
    blur: () => host.dispatch(new Event("focusout", { bubbles: true }), field()),
    async changed(next: ItemDetail, event = true) {
      server = next;

      if (event)
        await act(async () => {
          Feed.active.dispatchEvent(
            new MessageEvent("change", { data: JSON.stringify({ items: [`${id}/item.yaml`] }) }),
          );
        });
    },
    answer: (response: Response) => act(async () => answer.resolve(response)),
    async [Symbol.asyncDispose]() {
      await board[Symbol.asyncDispose]();
      network.mockRestore();
      status.mockRestore();

      for (const part of layout) part.mockRestore();
    },
  };
}

test("reword keeps the draft on stale and resubmits against the changed waiting body", async () => {
  await using view = await editor("reword", ["a"]);
  const { initial } = view;
  await view.button(en.chat.reword);
  await view.type(view.message()!);
  const changed = { ...waiting("a", 0), body: "Their edit" };
  await view.changed({
    ...initial,
    doc: { ...initial.doc, feedback: [changed] },
    revisions: { ...initial.revisions, item: "i2" },
  });
  using errors = spyOn(toast, "error").mockReturnValue("");
  await view.button(en.chat.save);
  await view.answer(stale());
  expect(view.writes.map(({ body }) => body)).toEqual([
    JSON.stringify({
      feedbackId: "a",
      body: "My draft",
      seenBody: "request a",
      ifMatch: { owner: initial.doc.created, item: "i2" },
    }),
  ]);
  expect(view.message()?.value).toBe("My draft");
  expect(errors.mock.calls.map(([message]) => message)).toEqual([en.item.staleWrite]);
  await view.changed(
    {
      ...initial,
      doc: { ...initial.doc, feedback: [{ ...changed, body: "My draft" }] },
      revisions: { ...initial.revisions, item: "i3" },
    },
    false,
  );
  await view.button(en.chat.save);
  expect(view.writes[1]?.body).toBe(
    JSON.stringify({
      feedbackId: "a",
      body: "My draft",
      seenBody: "Their edit",
      ifMatch: { owner: initial.doc.created, item: "i2" },
    }),
  );
  expect(view.message()).toBeNull();
});

test("cancel-all retries only requests still waiting from the line the user saw", async () => {
  await using view = await editor("cancel-all", ["a", "b"]);
  const { initial } = view;
  await view.button(en.chat.cancelAll);
  await view.changed(
    {
      ...initial,
      doc: { ...initial.doc, feedback: [request("a", 0), waiting("b", 1), waiting("new", 2)] },
      revisions: { ...initial.revisions, item: "i2" },
    },
    false,
  );
  await view.answer(stale());
  const owner = initial.doc.created;
  expect(view.writes.map(({ body }) => body)).toEqual([
    JSON.stringify({ feedbackIds: ["a", "b"], ifMatch: { owner, item: "i1" } }),
    JSON.stringify({ feedbackIds: ["b"], ifMatch: { owner, item: "i2" } }),
  ]);
});

for (const kind of ["details", "status", "chat", "kept", "upload"]) {
  test(`a late ${kind} answer cannot roll the editor or session back past an SSE refresh`, async () => {
    await using view = await editor(`late-${kind}`);
    const { initial } = view;

    if (kind === "details") {
      await view.type();
      await view.blur();
    } else await view.begin();
    expect(view.writes).toHaveLength(1);

    const fresh = {
      ...initial,
      doc: { ...initial.doc, title: "Agent title" },
      planning: { ...initial.planning, revision: 1 },
      revisions: { ...initial.revisions, item: "i2", planning: "restored" },
    };

    await view.changed(fresh);
    expect(view.shown()?.planning?.revision).toBe(1);

    const old = Match.value(kind).pipe(
      Match.when("chat", () => ({
        item: initial,
        feedbackId: "sent",
        warnings: [],
        sent: "claude",
      })),
      Match.when("upload", () => ({ item: initial, added: [reference.path] })),
      Match.orElse(() => initial),
    );

    await view.answer(Response.json(old));
    expect(view.shown()?.planning?.revision).toBe(1);
    expect(view.session.item?.doc.title).toBe("Agent title");
    expect(view.session.item?.planning?.revision).toBe(1);
  });
}

test("details retries an unchanged field once using the read after rejection", async () => {
  await using view = await editor("retry-details");
  await view.type();
  await view.blur();
  const { initial } = view;
  await view.changed({ ...initial, revisions: { ...initial.revisions, item: "i2" } }, false);
  await view.answer(stale());
  expect(view.writes.map(({ body }) => body)).toEqual(
    ["i1", "i2"].map((item) =>
      JSON.stringify({ title: "My draft", ifMatch: { owner: initial.doc.created, item } }),
    ),
  );
});

for (const field of ["details", "sidebar"]) {
  for (const early of [true, false]) {
    test(`${field} title changed ${early ? "before blur" : "on stale"} keeps the draft and saves on the next blur`, async () => {
      await using view = await editor(`${field}-title-${early}`);
      const { initial } = view;
      using errors = spyOn(toast, "error").mockReturnValue("");
      await view.type();
      await view.changed(
        {
          ...initial,
          doc: { ...initial.doc, title: "Their title" },
          revisions: { ...initial.revisions, item: "i2" },
        },
        early,
      );
      await view.blur();

      if (!early) await view.answer(stale());
      expect(view.writes).toHaveLength(early ? 0 : 1);
      expect(view.field().value).toBe("My draft");
      expect(errors.mock.calls.map(([message]) => message)).toEqual([en.item.staleWrite]);

      const saved = {
        ...initial,
        doc: { ...initial.doc, title: "My draft" },
        revisions: { ...initial.revisions, item: "i3" },
      };

      await view.changed(saved, false);
      await view.blur();

      if (early) await view.answer(Response.json(saved));
      expect(view.writes.at(-1)?.body).toBe(
        JSON.stringify({ title: "My draft", ifMatch: { owner: initial.doc.created, item: "i2" } }),
      );
      expect(view.shown()?.doc.title).toBe("My draft");
      expect(errors).toHaveBeenCalledTimes(1);
    });
  }
}

test("removing a source on stale keeps sources added meanwhile", async () => {
  await using view = await editor("retry-source");
  const { initial } = view;
  await view.click(en.composer.sources.remove("brief.txt"));
  const added = { path: "new.txt" };
  await view.changed(
    {
      ...initial,
      doc: { ...initial.doc, sources: [added, ...initial.doc.sources] },
      revisions: { ...initial.revisions, item: "i2" },
    },
    false,
  );
  await view.answer(stale());
  expect(view.writes[1]?.body).toBe(
    JSON.stringify({ sources: [added], ifMatch: { owner: initial.doc.created, item: "i2" } }),
  );
});

for (const kind of ["media", "references"]) {
  test(`a stale ${kind} upload sends its original owner and never retries on the replacement`, async () => {
    const { api } = await import("../web/src/api.ts");
    const { writeItem } = await import("../web/src/lib/item-store.ts");
    await using view = await editor("late-upload");
    const { id, doc } = view.initial;
    const file = new File(["clip"], "clip.mp4");

    if (kind === "media")
      void writeItem(id, { owns: ["files"], send: (match) => api.uploadMedia(id, file, match) });
    else await view.begin();
    const body = view.writes[0]?.body;
    expect(body instanceof FormData && body.get("owner")).toBe(doc.created ?? "");
    await view.changed(episode(id, "replacement"), false);
    await view.answer(stale("owner", "replacement"));
    expect(view.shown()?.doc.created).toBe("replacement");
    expect(view.writes).toHaveLength(1);
  });
}

test("delayed reference removal names the file seen before the toast", async () => {
  await using view = await editor("delayed-remove");
  await view.click(en.attachments.remove(reference.name));
  const notice = toast.getHistory().at(-1)!;
  expect(view.writes).toHaveLength(0);
  await view.changed({ ...view.initial, references: [{ ...reference, size: 22, mtime: 88 }] });

  if (!("onDismiss" in notice) || !notice.onDismiss) throw new Error("No removal toast");
  await act(async () => notice.onDismiss?.(notice));
  await view.answer(Response.json(view.initial));
  const ifMatch = { owner: view.initial.doc.created };
  expect(view.writes[0]?.body).toBe(
    JSON.stringify({ path: reference.path, expect: { size: 14, mtime: 77 }, ifMatch }),
  );
});
