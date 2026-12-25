import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";

import { Effect, Option } from "effect";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import type { ItemDetail } from "../web/src/api.ts";
import type { CreativePage } from "../web/src/components/editor/creative-page.ts";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { holdDraft } from "../web/src/lib/newVideo.ts";
import { FakeDocument, FakeElement, FakeNode, FakeWindow } from "./canvasWindowDom.ts";
import { episode } from "./editorTabsSupport.ts";
import { testEffect } from "./effect.ts";
import { editable } from "./pointerPartSupport.ts";
import {
  api,
  applyPointerRequestEnv,
  i18n,
  NewVideo,
  resetPointerRequests,
  restorePointerRequestEnv,
  settle,
  show,
  teaser,
} from "./pointerRequestSupport.ts";
import { boardServer, decodedOf } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const { ItemDetail: Detail } = await import("../web/src/api.ts");

const { blankAttempt, startBlankCanvas } = await import("../web/src/views/new-video-start.ts");

const { itemStore } = await import("../web/src/lib/item-store.ts");

const { clearHandedPointers } = await import("../web/src/lib/pointer-handoff.ts");

const { clearBlankCanvasDrafts } = await import("../web/src/lib/blank-canvas-draft.ts");

const { BLANK_CANVAS_PICK, useStoryPage } =
  await import("../web/src/components/editor/creative-page.ts");

const { PlanningEntryButton } = await import("../web/src/components/editor/planning-entry.tsx");

beforeAll(applyPointerRequestEnv);

afterEach(() => {
  resetPointerRequests();
  clearHandedPointers();
  clearBlankCanvasDrafts();
});

afterAll(restorePointerRequestEnv);

const clip = { name: "clip.mp4", kind: "video" as const, size: 5, mtime: 1 };

const book = {
  version: 1 as const,
  created: "1",
  versions: [],
  drafts: [],
  canvas: { items: [] },
};

function blankVideo(extra: Partial<Parameters<typeof startBlankCanvas>[0]> = {}) {
  return { title: Option.none(), fallback: "Untitled", ...extra };
}

async function open(item: ItemDetail, session = new EditorSession()) {
  session.rememberItem(item);
  const pages: (CreativePage | undefined)[] = [];

  function Probe({ data }: { data: ItemDetail }) {
    pages.push(useStoryPage(data, session.getRun()));

    return null;
  }

  const mounted = await show(
    createElement(EditorContext, { value: session }, createElement(Probe, { data: item })),
  );

  return { ...mounted, session, page: () => pages.at(-1) };
}

test("blank attempts are scoped to their own draft and discard replaced files or ownership", async () => {
  const first = episode("blank-owned");
  const second = episode("blank-other-draft");
  const third = episode("blank-replaced-footage");
  const fourth = episode("blank-new-owner");
  const footage = new File(["video"], clip.name, { type: "video/mp4" });
  const replacement = new File(["video"], clip.name, { type: "video/mp4" });

  using create = spyOn(api, "createItem")
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second)
    .mockResolvedValueOnce(third)
    .mockResolvedValueOnce(fourth);

  using upload = spyOn(api, "uploadMedia").mockRejectedValue(new Error("Offline"));

  const attempt = blankAttempt();
  const video = blankVideo({ footage });

  await expect(startBlankCanvas(video, attempt)).rejects.toThrow("Offline");
  expect(attempt.item?.id).toBe(first.id);

  const other = blankAttempt();
  await expect(startBlankCanvas(video, other)).rejects.toThrow("Offline");
  expect(other.item?.id).toBe(second.id);

  const replaced = { ...video, footage: replacement };

  await expect(startBlankCanvas(replaced, attempt)).rejects.toThrow("Offline");
  expect(attempt.item?.id).toBe(third.id);

  itemStore(third.id).seed({ ...third, doc: { ...third.doc, created: "replacement" } });
  await expect(startBlankCanvas(replaced, attempt)).rejects.toThrow("Offline");
  expect([attempt.item?.id, create.mock.calls.length]).toEqual([fourth.id, 4]);
  expect(upload.mock.calls.map(([id, file]) => [id, file])).toEqual([
    [first.id, footage],
    [second.id, footage],
    [third.id, replacement],
    [fourth.id, replacement],
  ]);
});

test("a retry after media upload and reference failure keeps footage and restores references", async () => {
  const item = episode("blank-partial");
  const footage = new File(["video"], clip.name, { type: "video/mp4" });
  const file = new File(["brief"], "brief.txt");

  const reference = {
    path: "references/brief.txt",
    name: file.name,
    size: 5,
    mtime: 1,
    dir: false,
  };

  const filmed = { ...item, media: [clip] };
  const final = { ...filmed, references: [reference] };

  using create = spyOn(api, "createItem").mockResolvedValue(item);
  using upload = spyOn(api, "uploadMedia").mockResolvedValue(filmed);

  using refs = spyOn(api, "uploadReferences")
    .mockImplementationOnce(async () => {
      itemStore(item.id).expire();
      throw new Error("Offline refs");
    })
    .mockResolvedValue({ item: final, added: [reference.path] });

  const attempt = blankAttempt();
  const video = blankVideo({ footage, uploads: [{ file, path: file.name }] });

  await expect(startBlankCanvas(video, attempt)).rejects.toThrow("Offline refs");
  expect(await startBlankCanvas(video, attempt)).toBe(true);
  expect([create.mock.calls.length, upload.mock.calls.length, refs.mock.calls.length]).toEqual([
    1, 1, 2,
  ]);

  await using canvas = await open(final);
  expect(canvas.session.get("attachments")).toEqual([reference.path]);
});

test("unrelated item media does not suppress uploading this draft's footage", async () => {
  const item = { ...episode("blank-unrelated-media"), media: [clip] };
  const footage = new File(["video"], clip.name, { type: "video/mp4" });

  using create = spyOn(api, "createItem").mockResolvedValue(item);
  using upload = spyOn(api, "uploadMedia").mockResolvedValue(item);

  expect(await startBlankCanvas(blankVideo({ footage }), blankAttempt())).toBe(true);
  expect([create.mock.calls.length, upload.mock.calls.length]).toEqual([1, 1]);
});

test("replacing footage after a reference failure uploads the new file", async () => {
  const item = episode("blank-replaced-after-refs");
  const next = episode("blank-replaced-after-refs-new");
  const first = new File(["video"], clip.name, { type: "video/mp4" });
  const replacement = new File(["video"], clip.name, { type: "video/mp4" });
  const file = new File(["brief"], "brief.txt");

  using create = spyOn(api, "createItem").mockResolvedValueOnce(item).mockResolvedValueOnce(next);

  using upload = spyOn(api, "uploadMedia").mockImplementation(async (id) => ({
    ...(id === item.id ? item : next),
    media: [clip],
  }));

  using refs = spyOn(api, "uploadReferences")
    .mockRejectedValueOnce(new Error("Offline refs"))
    .mockResolvedValue({ item: { ...next, media: [clip] }, added: [] });

  const attempt = blankAttempt();
  const uploads = [{ file, path: file.name }];

  await expect(startBlankCanvas(blankVideo({ footage: first, uploads }), attempt)).rejects.toThrow(
    "Offline refs",
  );
  expect(await startBlankCanvas(blankVideo({ footage: replacement, uploads }), attempt)).toBe(true);
  expect([create.mock.calls.length, refs.mock.calls.length]).toEqual([2, 2]);
  expect(upload.mock.calls.map(([id, uploaded]) => [id, uploaded])).toEqual([
    [item.id, first],
    [next.id, replacement],
  ]);
});

testEffect(tempWorkspace()).live(
  "an unpublished composition opens in the editor unless the canvas is chosen or has work",
  () =>
    Effect.gen(function* () {
      const { item } = yield* editable("Unpublished");
      const { send } = yield* boardServer();
      const detail = yield* decodedOf(Detail, yield* send(`/api/item?id=${item.id}`));
      expect(detail.media).toHaveLength(0);

      yield* Effect.promise(async () => {
        await using view = await open(detail);
        expect(view.page()).toBeUndefined();

        await act(() => view.session.set("storyPick", BLANK_CANVAS_PICK));
        expect(view.page()?.kind).toBe("blank");

        const note = { kind: "note" as const, id: "idea", text: "Intro", x: 0, y: 0 };

        await using resumed = await open({
          ...detail,
          planning: { ...book, canvas: { items: [note] } },
        });

        expect(resumed.page()?.kind).toBe("blank");
      });
    }),
);

test("editing a restored first draft keeps the item on the editor until planning canvas opens", async () => {
  const item = episode("blank-editor-landing");
  const session = new EditorSession();

  session.rememberItem(item);
  session.restoreFirstDraft({
    message: "Make a film",
    versions: 1,
    creative: { kind: "ideas" },
    agent: "claude",
    settings: {},
    attachments: [],
    pointers: [],
    attempt: undefined,
  });

  await using canvas = await open(item, session);
  expect(canvas.page()).toBeUndefined();

  await act(() => session.set("message", "A different prompt"));
  await settle();
  expect(canvas.page()).toBeUndefined();

  await act(() => session.set("storyPick", BLANK_CANVAS_PICK));
  expect(canvas.page()?.kind).toBe("blank");
});

test("an item with canvas history can reopen the planning canvas after its last item is removed", async () => {
  const feedback = {
    id: "draw",
    at: "1",
    author: "user",
    status: "open",
    body: "Draw this",
    canvas: { selected: [], revision: 1 },
  } as const;

  const item = {
    ...episode("blank-reopen-history"),
    planning: book,
    doc: { ...episode("blank-reopen-history").doc, feedback: [feedback] },
  };

  const session = new EditorSession();
  session.rememberItem(item);

  await using view = await show(
    createElement(EditorContext, { value: session }, createElement(PlanningEntryButton, { item })),
  );

  expect(view.text()).toContain(i18n.messages().strip.planningCanvas);
});

function elements(root: FakeNode): FakeElement[] {
  return root.childNodes.flatMap((node) =>
    node instanceof FakeElement ? [node, ...elements(node)] : elements(node),
  );
}

interface Flags {
  readonly readOnly?: boolean;
  readonly disabled?: boolean;
  readonly type?: string;
}

function property(node: FakeElement, key: keyof Flags) {
  // SAFETY: React assigns these properties on the rendered fake DOM element.
  return (node as FakeElement & Flags)[key];
}

function flag(node: FakeElement, key: keyof Flags) {
  const value = property(node, key);

  return value ?? node.hasAttribute(key);
}

test("blank canvas creation locks the composer, uploads and pointer controls until it settles", async () => {
  const window = new FakeWindow(new FakeDocument());
  const replaced: string[] = [];

  const place = {
    search: "?api=http://cutfac.test",
    hash: "#/new",
    replace: (url: string) => void replaced.push(url),
  };

  const storage = new Map<string, string>();

  const names = [
    "window",
    "document",
    "location",
    "HTMLElement",
    "Element",
    "Node",
    "localStorage",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "MutationObserver",
    "ResizeObserver",
    "IntersectionObserver",
    "EventSource",
  ] as const;

  const saved = names.map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );

  const creating = Promise.withResolvers<ItemDetail>();
  const item = episode("blank-locked");
  using agents = spyOn(api, "agents").mockResolvedValue([]);
  using create = spyOn(api, "createItem").mockReturnValue(creating.promise);

  holdDraft({ pointers: [teaser()] });

  Object.assign(globalThis, {
    window: Object.assign(window, { location: place }),
    document: window.document,
    location: place,
    HTMLElement: FakeElement,
    Element: FakeElement,
    Node: FakeNode,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => void clearTimeout(id),
    MutationObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    EventSource: class extends EventTarget {
      close() {}
    },
  });

  const host = window.document.body.appendChild(window.document.createElement("div"));
  const container: Pick<Element, "nodeType"> = host;
  // SAFETY: React only uses the node methods the fake DOM implements.
  const root = createRoot(container as Element);

  try {
    await act(() => root.render(createElement(NewVideo, { defaultAgent: "claude" })));

    const button = elements(host).find(
      (node) =>
        node.localName === "button" &&
        node.textContent.includes(i18n.messages().creative.blankCanvas),
    );

    expect(button).toBeDefined();
    await act(() => {
      const event = new Event("click", { bubbles: true });
      Object.defineProperty(event, "target", { value: button });
      host.dispatchEvent(event);
    });
    await settle();

    expect(agents).toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    const textarea = elements(host).find((node) => node.localName === "textarea")!;
    expect([flag(textarea, "readOnly"), flag(button!, "disabled")]).toEqual([true, true]);
    expect(
      elements(host).some(
        (node) =>
          node.localName === "button" &&
          node.getAttribute("aria-label") === i18n.messages().attachments.detach("teaser"),
      ),
    ).toBe(false);

    const uploadButton = elements(host).find(
      (node) =>
        node.localName === "button" && node.textContent.includes(i18n.messages().creative.footage),
    );

    expect(flag(uploadButton!, "disabled")).toBe(true);

    const fileInputs = elements(host).filter(
      (node) => node.localName === "input" && property(node, "type") === "file",
    );

    expect(fileInputs.length).toBeGreaterThan(0);

    const dropped = new File(["locked"], "locked.mp4", { type: "video/mp4" });

    await act(() => {
      for (const input of fileInputs) {
        Object.assign(input, { files: [dropped], value: dropped.name });
        const event = new Event("change", { bubbles: true });
        Object.defineProperty(event, "target", { value: input });
        host.dispatchEvent(event);
      }
    });
    await settle();
    expect(
      elements(host).some(
        (node) =>
          node.localName === "video" ||
          node.localName === "img" ||
          node.textContent.includes(dropped.name) ||
          node.getAttribute("aria-label") === i18n.messages().attachments.detach(dropped.name),
      ),
    ).toBe(false);

    await act(async () => {
      creating.resolve(item);
      await new Promise((resolve) => setImmediate(resolve));
    });
    expect(flag(textarea, "readOnly")).toBe(false);
    expect(replaced).toEqual([`#/item/${item.id}`]);
  } finally {
    try {
      await act(() => root.unmount());
      host.remove();
    } finally {
      for (const [name, descriptor] of saved)
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
    }
  }
});
