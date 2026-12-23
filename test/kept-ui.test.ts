import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act, cloneElement, createElement, useLayoutEffect, useState } from "react";
import { toast } from "sonner";

import { sceneId } from "../src/core/sceneSchema.ts";
import type { ItemDetail, ItemPointer } from "../web/src/api.ts";
import type { RequestActions } from "../web/src/components/editor/request-actions.ts";
import { en } from "../web/src/i18n/en.tsx";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { LiveState } from "../web/src/lib/live.ts";
import { holdDraft } from "../web/src/lib/newVideo.ts";
import { itemWith, request } from "./boardRequests.ts";
import * as dragHost from "./editorDragSupport.ts";
import { episode } from "./editorTabsSupport.ts";
import { Host, mount, noop, pointer, transfer, video } from "./itemPointerDragSupport.ts";
import { renderEnglish } from "./renderEnglish.ts";

beforeAll(dragHost.setupEditorDragHost);

afterAll(dragHost.restoreEditorDragHost);

const empty = { ...episode("opening"), kept: [] };

const ifMatch = { owner: empty.doc.created, kept: empty.revisions.kept };

const entry = { pointer, title: "Before rename", added: "2026-11-01", state: "available" } as const;

const kept = { ...empty, kept: [entry] };

const clip = (id: string, created: string) => ({
  ...entry,
  state: "replaced" as const,
  pointer: { ...pointer, item: { id, created } },
});

const replaced = clip(video.id, "old");

const remove = en.composer.sources.remove(video.title);

const gone = {
  ...entry,
  state: "missing" as const,
  pointer: { ...pointer, item: { id: "gone" } },
};

const extra = { ...video, id: "outro", title: "Outro" };

const full = Array.from({ length: 5 }, (_, i) => ({
  ...entry,
  pointer: { ...pointer, item: { id: `other-${i}` } },
}));

async function editor(initial: ItemDetail, details = false, drafts: readonly ItemPointer[] = []) {
  const client = await import("../web/src/api.ts");
  const { itemStore, useItemStore } = await import("../web/src/lib/item-store.ts");
  const read = spyOn(client.api, "item").mockResolvedValue(initial);
  const changes = spyOn(client, "onWorkspaceChange").mockReturnValue(noop);
  await itemStore(initial.id).refresh();
  const { ItemPointerProvider } = await import("../web/src/components/item-pointer-provider.tsx");
  const { Thumbnail } = await import("../web/src/views/Thumbnail.tsx");
  const { SourceChips } = await import("../web/src/components/editor/sources.tsx");
  const hooks = await import("../web/src/hooks.ts");
  const data = [video, extra, { ...video, id: initial.id }];
  const live = spyOn(hooks, "useLive");
  live.mockReturnValue({ state: LiveState.Loaded({ data }), data, reload: noop, setData: noop });
  const network = spyOn(globalThis, "fetch");
  network.mockRejectedValue(new Error("Unexpected request"));
  const session = new EditorSession();
  session.rememberItem(initial);
  session.set(
    "pointers",
    drafts.map((value, i) => ({ pointer: value, token: String(i) })),
  );
  const board = await mount();
  const { host } = board;
  const fire = dragHost.nativeDrag(host);
  const composer = await dragHost.composerNode({ item: initial, target: {} });
  let refresh: (id: string) => void;

  function Panel() {
    const [id, show] = useState(initial.id);
    const { data: item } = useItemStore(id, session);
    useLayoutEffect(() => {
      refresh = show;
    }, []);

    if (!item) return null;

    return details ? createElement(SourceChips, { item }) : cloneElement(composer, { item });
  }

  const find = (name: string) => host.querySelector(`[aria-label="${name}"]`);

  const view = {
    stale(next: ItemDetail) {
      read.mockResolvedValue({ ...next, revisions: { ...next.revisions, kept: "new" } });
      const stale = { part: "kept", current: "new" };
      network.mockResolvedValueOnce(Response.json({ error: "Changed", stale }, { status: 409 }));
    },
    host,
    session,
    find,
    network,
    refresh: (next: ItemDetail) =>
      act(async () => {
        read.mockResolvedValue(next);
        await itemStore(next.id).refresh();
        refresh(next.id);
      }),
    options: () =>
      host.querySelectorAll('[role="option"]').map((node) => node.getAttribute("data-value")),
    reply: (item: ItemDetail) => network.mockResolvedValueOnce(Response.json(item)),
    async show(source: ItemPointer) {
      const thumbnail = createElement(Thumbnail, { key: "source", item: video, pointer: source });
      const context = { key: "editor", value: session };
      const panel = createElement(EditorContext, context, createElement(Panel));
      const scope = { children: [thumbnail, panel] };
      await act(async () => board.show(createElement(ItemPointerProvider, scope)));
    },
    async drag() {
      const drag = transfer();
      const source = host.querySelector('[draggable="true"]')!;
      await host.fire("dragstart", source, drag);
      await fire("dragover", source, drag);

      return async (target: Host) => {
        await fire("dragover", target, drag);
        // Chromium can flush React updates between document capture and the root handler.
        await fire("drop", target, drag);
        await fire("dragend", source, drag);
      };
    },
    click(name: string) {
      const target = find(name);
      expect(target).not.toBeNull();

      return host.dispatch(new Event("click", { bubbles: true }), target!);
    },
    async [Symbol.asyncDispose]() {
      network.mockRestore();
      live.mockRestore();
      changes.mockRestore();
      read.mockRestore();
      await board[Symbol.asyncDispose]();
    },
  };

  await view.show(pointer);

  return view;
}

test("an empty chat offers a persistent drop only during a video drag, never for a scene", async () => {
  for (const initial of [empty, episode(sceneId(empty.id, "abcd1234", 1))]) {
    await using view = await editor(initial);
    expect(view.find("Always reference")).toBeNull();
    const drop = await view.drag();
    const row = view.find("Always reference");

    if (initial !== empty) {
      expect(row).toBeNull();
      continue;
    }

    expect(row).not.toBeNull();
    view.reply(kept);
    await drop(row!);
    expect(view.network).toHaveBeenCalledWith(
      expect.stringContaining("/api/item/kept?id=opening"),
      expect.objectContaining({ method: "POST", body: JSON.stringify({ add: pointer, ifMatch }) }),
    );
    expect(view.find(remove)).not.toBeNull();
    expect(view.session.get("pointers")).toEqual([]);
  }
});

test("an empty drag-only target still explains a self drop after document capture", async () => {
  for (const details of [false, true]) {
    await using view = await editor(empty, details);
    await view.show({ ...pointer, item: { id: empty.id } });
    const drop = await view.drag();
    const before = toast.getHistory().length;
    await drop(view.find(details ? en.composer.sources.list : en.kept.label)!);
    expect(toast.getHistory().slice(before)).toMatchObject([{ title: en.pointers.self }]);
    expect(view.network).not.toHaveBeenCalled();
  }
});

test("Details refuses a part, the video itself and a sixth reference without writing", async () => {
  await using view = await editor({ ...empty, kept: full }, true);

  for (const [source, title] of [
    [
      { ...pointer, part: { key: "cut", revision: "live", timecode: 2 } },
      "Only whole videos can be kept as references.",
    ],
    [{ ...pointer, item: { id: empty.id } }, en.pointers.self],
    [pointer, "You can keep up to 5 reference videos on this video."],
  ] as const) {
    await view.show(source);
    const drop = await view.drag();
    const list = view.find(en.composer.sources.list);
    expect(list).not.toBeNull();
    const before = toast.getHistory().length;
    await drop(list!);
    expect(toast.getHistory().slice(before)).toMatchObject([{ title }]);
    expect(view.network).not.toHaveBeenCalled();
  }
});

function undoButton() {
  const notice = toast.getHistory().at(-1);
  expect(notice).toMatchObject({ duration: 5000, action: { label: en.attachments.undo } });
  const action = notice && "action" in notice && notice.action;

  if (!(action instanceof Object && "onClick" in action)) throw new Error("No undo");

  // SAFETY: The toast action does not read the click event.
  return () => act(async () => action.onClick({} as React.MouseEvent<HTMLButtonElement>));
}

test("Details removes a kept video immediately and offers five seconds to undo just once", async () => {
  await using view = await editor(kept, true);
  view.reply({ ...empty, revisions: { ...empty.revisions, kept: "removed" } });
  await view.click(remove);
  expect(view.find(remove)).toBeNull();
  const undo = undoButton();
  view.reply(kept);
  await undo();
  await undo();
  expect(view.network.mock.calls.map(([, init]) => init?.body)).toEqual([
    JSON.stringify({ remove: video.id, ifMatch }),
    JSON.stringify({ add: pointer, ifMatch: { ...ifMatch, kept: "removed" } }),
  ]);
  expect(view.find(remove)).not.toBeNull();
});

test("a second click while removal is pending does not remove or notify twice", async () => {
  await using view = await editor(kept, true);
  const pending = Promise.withResolvers<Response>();
  view.network.mockReturnValueOnce(pending.promise);
  const before = toast.getHistory().length;
  await view.click(remove);
  await view.click(remove);
  await act(async () => pending.resolve(Response.json(empty)));
  expect(view.network).toHaveBeenCalledTimes(1);
  expect(toast.getHistory().slice(before)).toMatchObject([{ title: en.kept.removed }]);
});

test("undo checks the refreshed list rather than adding to a full or unreadable file", async () => {
  for (const [next, title] of [
    [{ ...empty, keptError: "Unreadable" }, en.kept.error],
    [{ ...empty, kept: full }, en.kept.limit(5)],
  ] as const) {
    await using view = await editor(kept);
    view.reply(empty);
    await view.click(remove);
    const undo = undoButton();
    await view.refresh(next);
    await undo();
    expect(view.network).toHaveBeenCalledTimes(1);
    expect(toast.getHistory().at(-1)).toMatchObject({ title });
  }
});

test("a late removal cannot replace another video's references", async () => {
  await using view = await editor(kept, true);
  const pending = Promise.withResolvers<Response>();
  view.network.mockReturnValueOnce(pending.promise);
  await view.click(remove);
  await view.refresh({ ...kept, id: "next" });
  await act(async () => pending.resolve(Response.json(empty)));
  expect(view.find(remove)).not.toBeNull();
});

test("missing and replaced videos can be removed without a broken undo action", async () => {
  for (const unavailable of [gone, replaced]) {
    await using view = await editor({ ...empty, kept: [unavailable] }, true);
    view.reply(empty);
    const before = toast.getHistory().length;
    await view.click(en.composer.sources.remove(unavailable.title));
    expect(view.network).toHaveBeenCalledTimes(1);
    const notices = toast.getHistory().slice(before);
    expect(notices.some((notice) => "action" in notice && !!notice.action)).toBe(false);
  }
});

test("a stale remove never offers undo for another writer's removal", async () => {
  await using view = await editor(kept, true);
  view.stale(empty);
  view.reply(empty);
  const before = toast.getHistory().length;
  await view.click(remove);
  expect(toast.getHistory().slice(before)).toEqual([]);
  expect(view.network).toHaveBeenCalledTimes(1);
});

test("a stale remove warns instead of deleting a replacement under a Unicode alias", async () => {
  using error = spyOn(toast, "error");
  await using view = await editor({ ...empty, kept: [clip("café", "old")] }, true);
  view.stale({ ...empty, kept: [clip("café".normalize("NFD"), "new")] });
  view.reply(empty);
  await view.click(en.composer.sources.remove(replaced.title));
  expect(view.network).toHaveBeenCalledTimes(1);
  expect(error.mock.calls.at(-1)?.[0]).toBe(en.item.staleWrite);
});

async function pickerDialog() {
  const command = await import("../web/src/components/ui/command.tsx");

  return spyOn(command, "CommandDialog");
}

test("a refetch that removes, replaces or repairs the relink target closes the picker for good", async () => {
  using dialog = await pickerDialog();
  dialog.mockImplementation(dragHost.InlineDialog);
  const original = { ...empty, kept: [replaced] };
  await using view = await editor(original, true);

  for (const next of [
    kept,
    { ...empty, kept: [clip(video.id, "other")] },
    { ...original, revisions: { ...empty.revisions, kept: "changed" } },
    { ...empty, kept: [gone] },
    empty,
    { ...empty, keptError: "Unreadable" },
  ]) {
    await view.click(`Relink: ${replaced.title}`);
    expect(view.options()).toEqual([video.id, extra.id]);
    await view.refresh(next);
    await view.refresh(original);
    expect(view.options()).toEqual([]);
  }
});

test("adding the fifth video excludes the owner and kept videos and returns focus to chat", async () => {
  using dialog = await pickerDialog();
  dialog.mockImplementation(dragHost.InlineDialog);
  const entries = [entry, ...full.slice(0, 3)];
  await using view = await editor({ ...empty, kept: entries });
  await view.click(en.pointers.choose);
  expect(view.options()).toEqual([extra.id]);
  await view.host.search(extra.id);

  const item = { id: extra.id, created: extra.created };
  const added = { ...entry, pointer: { ...pointer, item } };

  view.reply({ ...empty, kept: [...entries, added] });
  await view.host.key("Enter", 13);
  expect(view.find(en.composer.sources.remove(extra.title))).not.toBeNull();
  expect(document.activeElement?.tagName).toBe("TEXTAREA");
});

test("relinking a missing video chooses its replacement in the workspace picker", async () => {
  using dialog = await pickerDialog();
  dialog.mockImplementation(dragHost.InlineDialog);
  await using view = await editor({ ...empty, kept: [gone] }, true);
  expect(view.find(en.composer.sources.remove(gone.title))).not.toBeNull();
  await view.click(`Relink: ${gone.title}`);
  await view.host.search(video.id);
  view.reply(kept);
  await view.host.key("Enter", 13);
  expect(view.network.mock.calls[0]?.[1]?.body).toBe(
    JSON.stringify({ relink: { from: "gone", to: pointer }, ifMatch }),
  );
  expect(view.find(remove)).not.toBeNull();
  expect(document.activeElement?.tagName).toBe("UL");
});

test("Details restores list focus after the dialog closes without its original Relink button", async () => {
  using dialog = await pickerDialog();
  let finishClose = noop;
  dialog.mockImplementation(({ open, children, onOpenChangeComplete }) => {
    if (!open) finishClose = () => onOpenChangeComplete?.(false);

    return createElement("div", null, open && children);
  });
  await using view = await editor({ ...empty, kept: [gone] }, true);
  await view.click(`Relink: ${gone.title}`);
  await view.host.search(video.id);
  view.reply(kept);
  await view.host.key("Enter", 13);
  expect(view.find(`Relink: ${gone.title}`)).toBeNull();
  Object.assign(document, { activeElement: new Host("BODY") });
  finishClose();
  expect(document.activeElement?.getAttribute("aria-label")).toBe(en.composer.sources.list);
});

test("an unreadable reference list can be reset from Details", async () => {
  await using view = await editor({ ...empty, keptError: "Invalid list" }, true);
  view.reply(empty);
  await view.click("Recreate");
  expect(view.network.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ reset: true, ifMatch }));
  expect(view.find("Recreate")).toBeNull();
});

test("pinning preserves a draft when a different incarnation is already kept", async () => {
  const draft = clip("café", "new").pointer;
  await using view = await editor(empty, false, [draft]);
  const previous = { ...empty, kept: [clip("café".normalize("NFD"), "old")] };
  view.stale(previous);
  view.reply(previous);
  await view.click(`${en.kept.pin}: café`);
  expect(view.session.get("pointers")).toMatchObject([{ pointer: draft }]);
  expect(view.network).toHaveBeenCalledTimes(1);
});

test("pinning retries an unrelated kept change and moves the draft only on success", async () => {
  await using view = await editor(empty, false, [pointer]);
  view.stale({ ...empty, kept: [gone] });
  view.reply({ ...kept, kept: [gone, entry] });
  await view.click(`${en.kept.pin}: ${video.title}`);
  expect(view.network.mock.calls[1]?.[1]?.body).toBe(
    JSON.stringify({ add: pointer, ifMatch: { ...ifMatch, kept: "new" } }),
  );
  expect(view.session.get("pointers")).toEqual([]);
  expect(view.find(remove)).not.toBeNull();
});

test("only whole-video drafts on an existing video can be pinned", async () => {
  const part = { ...pointer, part: { key: "part", revision: "live", timecode: 2 } };

  for (const [item, attached, count] of [
    [empty, [pointer, part], 1],
    [episode(sceneId(empty.id, "abcd1234", 1)), [pointer], 0],
  ] as const) {
    await using view = await editor(item, false, attached);
    expect(view.host.querySelectorAll(`[title="${en.kept.pin}"]`)).toHaveLength(count);
    expect(view.find(en.attachments.detach(video.title))).not.toBeNull();
  }
});

test("the New video screen offers detach but not pin", async () => {
  const { NewVideo } = await import("../web/src/views/NewVideo.tsx");
  const hooks = await import("../web/src/hooks.ts");
  using agents = spyOn(hooks, "useAgentStatuses");
  agents.mockReturnValue([]);
  using live = spyOn(hooks, "useLive");
  const state = LiveState.Loading();
  live.mockReturnValue({ state, data: undefined, reload: noop, setData: noop });
  const ideas = await import("../web/src/components/first-ideas.tsx");
  using chips = spyOn(ideas, "FirstIdeaChips");
  chips.mockImplementation(() => createElement("div"));
  await using board = await mount();
  holdDraft({ pointers: [pointer] });
  await board.show(createElement(NewVideo, { defaultAgent: "queue" }));
  const detach = en.attachments.detach(video.id);
  expect(board.host.querySelector(`[aria-label="${detach}"]`)).not.toBeNull();
  expect(board.host.querySelector(`[title="${en.kept.pin}"]`)).toBeNull();
});

test("the board still opens an item response from before kept references", async () => {
  const { api } = await import("../web/src/api.ts");
  const previous = episode("before");
  using network = spyOn(globalThis, "fetch");
  network.mockResolvedValueOnce(Response.json(previous));
  expect(await api.item(previous.id)).toMatchObject(previous);
});

test("a sent message keeps its reference count and titles even when the list is now empty", async () => {
  const { Request } = await import("../web/src/components/editor/request.tsx");
  const i18n = await import("../web/src/i18n/index.ts");
  using locale = spyOn(i18n, "useLocale");
  locale.mockReturnValue("en");

  const feedback = request("root", 1, {
    status: "resolved",
    keptObservations: [
      { id: "intro", title: "Opening" },
      { id: "end", title: "Outro" },
      { id: "outro-id", title: "" },
    ],
  });

  // SAFETY: A resolved request invokes none of its actions during static rendering.
  const actions = { film: undefined, reuse: { current: null } } as RequestActions;

  const html = renderEnglish(
    createElement(Request, {
      item: itemWith([feedback]),
      feedback,
      number: 1,
      ahead: undefined,
      live: Option.none(),
      statuses: undefined,
      busy: false,
      onResolve: noop,
      actions,
    }),
  );

  expect(html).toContain('aria-label="Always reference 3: Opening, Outro, outro-id"');
  expect(html).toMatch(/title="Opening[^"]*Outro[^"]*outro-id"[^>]*>Always reference 3</);
});
