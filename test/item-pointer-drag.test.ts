import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act, createElement, createRef, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import type { ItemPointer, ItemSummary } from "../web/src/api.ts";
import { LiveState } from "../web/src/lib/live.ts";
import { heldDraft, holdDraft } from "../web/src/lib/newVideo.ts";
import { renderEnglish } from "./renderEnglish.ts";

const mime = "application/x-cutfac-pointer";

const noop = () => {};

const video: ItemSummary = {
  id: "intro",
  created: "2026-01-02",
  title: "겨울 휴가",
  dir: "items/intro",
  media: [{ kind: "image", name: "private.jpg", size: 5, mtime: 1 }],
  status: "done",
  updatedAt: 1,
  running: false,
  approvals: 0,
  questions: 0,
  openFeedback: 0,
  requests: [],
};

const pointer: ItemPointer = { kind: "item", item: { id: "intro", created: video.created } };

function transfer() {
  const data = new Map([
    ["text/plain", "https://example.com/#item/intro"],
    ["text/uri-list", "https://example.com/#item/intro"],
  ]);

  const items: { kind: string; getAsFile: () => File }[] = [];

  return {
    items,
    get types() {
      return items.length ? [...data.keys(), "Files"] : [...data.keys()];
    },
    effectAllowed: "all",
    dropEffect: "none",
    clearData: () => data.clear(),
    setData: (key: string, value: string) => data.set(key, value),
    getData: (key: string) => data.get(key) ?? "",
  };
}

const file = { kind: "file", getAsFile: () => new File(["sample"], "sample.txt") };

// React delegates native events to its root. Supply only the DOM operations used by these nodes.
class Host {
  nodeType = 1;
  style = {};
  value = "";
  ownerDocument = document;
  parentNode: Host | null = null;
  children: Host[] = [];
  attrs = new Map<string, string>();
  capture = new Map<string, EventListener>();
  bubble = new Map<string, EventListener>();
  events = new EventTarget();

  constructor(readonly tagName: string) {}

  get nodeName() {
    return this.tagName.toUpperCase();
  }

  get parentElement() {
    return this.parentNode;
  }

  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }

  get dataset() {
    return { pointerTarget: this.attrs.get("data-pointer-target") };
  }

  closest(selector: string): Host | null {
    if (this.matches(selector)) return this;

    return this.parentNode?.closest(selector) ?? null;
  }

  matches(selector: string) {
    const attributes = selector.matchAll(/(:not\()?\[([^=\]]+)(?:="([^"]*)")?\]/g);

    for (const [, not, name, value] of attributes) {
      const matches = value === undefined ? this.attrs.has(name!) : this.attrs.get(name!) === value;

      if (not ? matches : !matches) return false;
    }

    return true;
  }

  querySelectorAll(selector: string): Host[] {
    return this.children.flatMap((child) => {
      const nested = child.querySelectorAll(selector);

      return child.matches(selector) ? [child, ...nested] : nested;
    });
  }

  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  scrollIntoView() {}

  attachEvent() {}
  detachEvent() {}

  addEventListener(name: string, listener: EventListener, capture: boolean) {
    (capture ? this.capture : this.bubble).set(name, listener);
    this.events.addEventListener(name, listener);
  }

  removeEventListener(name: string, listener: EventListener) {
    this.events.removeEventListener(name, listener);
  }

  dispatchEvent(event: Event) {
    return this.events.dispatchEvent(event);
  }

  setAttribute(name: string, value: string | boolean | number) {
    this.attrs.set(name, String(value));
  }

  removeAttribute(name: string) {
    this.attrs.delete(name);
  }

  appendChild(child: Host) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
  }

  removeChild(child: Host) {
    this.children.splice(this.children.indexOf(child), 1);
  }

  async fire(type: string, target: Host, dataTransfer: ReturnType<typeof transfer>) {
    return this.dispatch(new Event(type, { bubbles: true, cancelable: true }), target, {
      dataTransfer,
    });
  }

  async key(key: string, keyCode: number, ime = false, type = "keydown", stamp?: number) {
    const target = this.querySelector('[role="combobox"]')!;
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "timeStamp", { value: stamp ?? performance.now() });

    return this.dispatch(event, target, { key, keyCode, isComposing: ime });
  }

  async search(value: string) {
    const input = this.querySelector('[role="combobox"]')!;
    await this.dispatch(new Event("focusin", { bubbles: true }), input);
    input.value = value;
    await this.key(value.at(-1)!, 65);
  }

  async dispatch(
    event: Event,
    target: Host,
    init?:
      | { dataTransfer: ReturnType<typeof transfer> }
      | { key: string; keyCode: number; isComposing: boolean },
  ) {
    const { type } = event;
    Object.assign(event, init);
    Object.defineProperty(event, "target", { value: target });

    await act(async () => {
      this.capture.get(type)?.(event);

      if (!event.cancelBubble) this.bubble.get(type)?.(event);
    });

    return event;
  }
}

const {
  document: previous,
  window,
  location,
  Element,
  IntersectionObserver,
  ResizeObserver,
  cancelAnimationFrame,
} = globalThis;

beforeAll(async () => {
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: Object.assign(new EventTarget(), { HTMLIFrameElement: EventTarget }),
    location: new URL("http://localhost/"),
  });
  await import("../web/src/views/GalleryTile.tsx");
  await import("../web/src/components/ui/dropzone.tsx");
  await import("../web/src/components/editor/composer-box.tsx");
  Object.assign(globalThis, {
    Element: Host,
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
    ResizeObserver: class {
      observe() {}
      unobserve() {}
    },
    cancelAnimationFrame() {},
    document: Object.assign(new EventTarget(), {
      activeElement: { hasAttribute: () => false },
      createElement: (name: string) => new Host(name),
      createElementNS: (_namespace: string, name: string) => new Host(name),
      createTextNode: () => new Host("#text"),
    }),
  });
});

afterAll(() => {
  Object.assign(globalThis, {
    document: previous,
    window,
    location,
    Element,
    IntersectionObserver,
    ResizeObserver,
    cancelAnimationFrame,
  });
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
});

async function mount() {
  const host = new Host("div");

  const container: Pick<HTMLElement, "nodeType" | "tagName"> = host;

  // SAFETY: A minimal host for React's delegated drag events, not a browser document.
  const root = createRoot(container as HTMLElement);

  const { Dropzone } = await import("../web/src/components/ui/dropzone.tsx");
  const files: string[] = [];
  const drops: ItemPointer[] = [];
  const outer: ItemPointer[] = [];

  const zone = createElement(Dropzone, {
    label: "File",
    onFiles: (entries) => files.push(...entries.map(({ path }) => path)),
    onPointerDrop: (value) => drops.push(value),
    pointerLabel: "Video",
  });

  const show = (node: ReactNode) => act(() => root.render(node));

  async function workspace(key = "first") {
    const { ItemPointerProvider, PointerDropTarget } =
      await import("../web/src/components/item-pointer-provider.tsx");

    const { Thumbnail } = await import("../web/src/views/Thumbnail.tsx");
    const hooks = await import("../web/src/hooks.ts");
    using live = spyOn(hooks, "useLive");
    const state = LiveState.Loading();
    live.mockReturnValue({ state, data: undefined, reload: noop, setData: noop });
    const source = createElement(Thumbnail, { key: "thumbnail", item: video, pointer });

    const target: ComponentProps<typeof PointerDropTarget> = {
      label: "Page",
      onPointerDrop: (value) => outer.push(value),
      children: zone,
    };

    const page = createElement(PointerDropTarget, { key: "page", ...target });
    const scope = { key, children: [source, page] };

    await show(createElement(ItemPointerProvider, scope));
  }

  return {
    host,
    show,
    files,
    drops,
    outer,
    workspace,
    plain: () => show(zone),
    [Symbol.asyncDispose]: async () => {
      const input = host.querySelector('[role="combobox"]');

      if (input) await host.dispatch(new Event("focusout", { bubbles: true }), input);

      await act(() => root.unmount());
    },
  };
}

test("both gallery links are draggable and the thumbnail carries only the video identity", async () => {
  const { Tile } = await import("../web/src/views/GalleryTile.tsx");
  const rename = await import("../web/src/components/rename-field.tsx");
  using renaming = spyOn(rename, "useRenaming");
  renaming.mockReturnValue(false);

  const markup = renderEnglish(
    createElement(Tile, {
      item: video,
      work: { kind: "quiet" },
      selected: false,
      formatTitle: (id) => id,
      onMenu() {},
      onToggle() {},
      menu: null,
    }),
  );

  expect(markup.match(/<a [^>]*draggable="true"/g) ?? []).toHaveLength(2);
  await using board = await mount();
  await board.workspace();
  const drag = transfer();
  await board.host.fire("dragstart", board.host.children[0]!, drag);
  expect(drag.types).toEqual([mime]);
  expect(drag.effectAllowed).toBe("copy");
  expect(JSON.parse(drag.getData(mime))).toEqual({
    version: 1,
    session: expect.any(String),
    pointer,
  });
});

test("mixed files + pointer drops once at the innermost target and never as a file", async () => {
  await using board = await mount();
  await board.plain();
  const drag = transfer();
  drag.items.push(file);
  const { host, files, drops, outer } = board;
  await host.fire("drop", host.children[0]!, drag);
  expect(files.splice(0)).toEqual(["sample.txt"]);
  drag.setData(mime, "foreign");
  await host.fire("drop", host.children[0]!, drag);
  expect(files).toEqual([]);
  await board.workspace();
  const page = host.children[1]!;
  await host.fire("dragstart", host.children[0]!, drag);
  await host.fire("drop", page.children[0]!.children[0]!, drag);
  expect(drops).toEqual([pointer]);
  expect(outer).toEqual([]);
  expect(files).toEqual([]);
  await host.fire("drop", page, drag);
  expect(outer).toEqual([pointer]);
});

test("malformed, other-version and other-workspace transfers cannot navigate, attach or upload", async () => {
  await using board = await mount();
  await board.plain();
  const { host, files, drops, outer } = board;
  const drag = transfer();
  drag.items.push(file);
  drag.setData(mime, "{");
  expect((await host.fire("drop", host.children[0]!, drag)).defaultPrevented).toBe(true);
  expect(files).toEqual([]);
  await board.workspace();
  await host.fire("dragstart", host.children[0]!, drag);
  const data = drag.getData(mime);
  holdDraft({ pointers: [pointer] });
  await board.workspace("second");
  expect(heldDraft()).toEqual({});
  const target = host.children[1]!.children[0]!;
  const current = transfer();
  await host.fire("dragstart", host.children[0]!, current);

  for (const invalid of [data, "{", current.getData(mime).replace('"version":1', '"version":2')]) {
    drag.setData(mime, invalid);
    expect((await host.fire("drop", target, drag)).defaultPrevented).toBe(true);
  }

  expect(drops).toEqual([]);
  expect(outer).toEqual([]);
  expect(files).toEqual([]);
});

test("instead of dragging, search done and archived namesakes and pick by keyboard, not IME Enter", async () => {
  const { ComposerBox } = await import("../web/src/components/editor/composer-box.tsx");
  const command = await import("../web/src/components/ui/command.tsx");
  using dialog = spyOn(command, "CommandDialog");
  const picked: ItemPointer[] = [];

  renderEnglish(
    createElement(ComposerBox, {
      scope: "whole",
      ideas: false,
      target: {},
      onClearTarget: noop,
      body: "",
      onBody: noop,
      onIdea: noop,
      placeholder: "",
      chips: null,
      pointerInput: {
        ownerId: "owner",
        pointers: [pointer],
        onAdd: (p) => picked.push(p),
        onRemove: noop,
      },
      onFiles: noop,
      ready: true,
      sending: false,
      onSend: noop,
      onStop: Option.none(),
      versions: 1,
      onVersions: noop,
      statuses: undefined,
      agent: "queue",
      picks: { codex: {}, claude: {}, opencode: {}, queue: {} },
      onPick: noop,
      inputRef: createRef<HTMLTextAreaElement>(),
    }),
  );

  // Open the composer's portal inline, with the actual command list and its keyboard handlers.
  const picker = dialog.mock.calls[0]?.[0];
  expect(picker?.title).toBe("Choose an existing video");
  const { ItemPointerProvider } = await import("../web/src/components/item-pointer-provider.tsx");
  const hooks = await import("../web/src/hooks.ts");
  using live = spyOn(hooks, "useLive");
  const history = await import("../web/src/components/editor/history-preview.tsx");
  using near = spyOn(history, "useNearView");
  near.mockReturnValue(false);
  const media = [{ kind: "video", name: "raw.mp4", size: 5, mtime: 2 }] as const;

  const data: ItemSummary[] = [
    video,
    { ...video, id: "owner" },
    { ...video, id: "partial", title: "여르미의 하루" },
    { ...video, id: "diary", title: "여름 일기" },
    { ...video, media, id: "ready", hasComposition: true },
    { ...video, media, id: "saved", status: "archived" },
  ];

  live.mockReturnValue({ state: LiveState.Loaded({ data }), data, reload: noop, setData: noop });
  await using board = await mount();

  const options = () =>
    board.host.querySelectorAll('[role="option"]').map((row) => row.getAttribute("data-value"));

  async function find(value: string) {
    const scope = { key: value, children: picker!.children };
    await board.show(createElement(ItemPointerProvider, scope));
    await board.host.search(value);
  }

  await find("여르");
  expect(options()).toEqual(["partial"]);
  const input = board.host.querySelector('[role="combobox"]')!;
  const { timeStamp } = await board.host.key("Enter", 229, true);
  expect(picked).toEqual([]);
  input.value = "여름";
  await board.host.dispatch(new Event("compositionend", { bubbles: true }), input);
  await board.host.key("Enter", 13, false, "keyup", timeStamp);
  expect(options()).toEqual(["diary"]);
  await board.host.key("Enter", 13, false, "keydown", timeStamp);
  expect(picked).toEqual([]);
  await board.host.key("Enter", 13);
  expect(picked.map((p) => p.item.id)).toEqual(["diary"]);

  await find("겨울");
  expect(options()).toEqual(["ready", "saved"]);
  const eager = board.host.querySelectorAll('[preload="metadata"]').length;
  await board.host.key("ArrowDown", 40);
  await board.host.key("Enter", 13, true);
  expect(picked.map((p) => p.item.id)).toEqual(["diary"]);
  await board.host.key("Enter", 13);
  expect(picked.map((p) => p.item.id)).toEqual(["diary", "saved"]);
  near.mockReturnValue(true);
  await find("ready");

  const raw = board.host
    .querySelectorAll("[src]")
    .some((node) => node.getAttribute("src")?.includes("raw.mp4"));

  const state = LiveState.Failed({ error: "offline", last: Option.some(data) });
  live.mockReturnValue({ state, data, reload: noop, setData: noop });
  await find("READY");
  expect({ eager, raw, options: options() }).toEqual({ eager: 0, raw: false, options: ["ready"] });
  await board.host.key("Enter", 13);
  expect(picked.map((p) => p.item.id)).toEqual(["diary", "saved", "ready"]);
});
