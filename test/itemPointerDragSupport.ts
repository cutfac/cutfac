import { spyOn } from "bun:test";

import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import type { ItemPointer, ItemSummary } from "../web/src/api.ts";
import { LiveState } from "../web/src/lib/live.ts";

export const mime = "application/x-cutfac-pointer";

export const noop = () => {};

export const video: ItemSummary = {
  revision: "intro",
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

export const pointer: ItemPointer = { kind: "item", item: { id: "intro", created: video.created } };

export function transfer() {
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

export const file = { kind: "file", getAsFile: () => new File(["sample"], "sample.txt") };

// React delegates native events to its root. Supply only the DOM operations used by these nodes.
export class Host {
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

const hostGlobals = [
  "IS_REACT_ACT_ENVIRONMENT",
  "window",
  "location",
  "Element",
  "IntersectionObserver",
  "ResizeObserver",
  "cancelAnimationFrame",
  "document",
] as const;

let savedGlobals: ReadonlyArray<readonly [string, PropertyDescriptor | undefined]> | undefined;

export async function setupPointerDragHost() {
  savedGlobals = hostGlobals.map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );

  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: Object.assign(new EventTarget(), { HTMLIFrameElement: EventTarget }),
    location: new URL("http://localhost/?api=http://cutfac.test"),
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
}

export function restorePointerDragHost() {
  for (const [key, descriptor] of savedGlobals ?? []) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }

  savedGlobals = undefined;
}

export async function mount() {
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
