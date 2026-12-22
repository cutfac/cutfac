import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import type { ItemSummary } from "../web/src/api.ts";
import { LiveState } from "../web/src/lib/live.ts";
import { testApiUrl } from "./boardApiLocation.ts";
import "./renderEnglish.ts";

const item: ItemSummary = {
  revision: "intro",
  id: "intro",
  created: "2026-01-02",
  title: "Intro",
  dir: "items/intro",
  media: [{ kind: "video", name: "film.mp4", size: 5, mtime: 1 }],
  status: "done",
  updatedAt: 1,
  running: false,
  approvals: 0,
  questions: 0,
  openFeedback: 0,
  requests: [],
};

// Minimal React host for the thumbnail and its delegated events.
class Host {
  nodeType = 1;
  ownerDocument = document;
  parentNode: Host | null = null;
  children: Host[] = [];
  listeners = new Map<string, EventListener>();

  constructor(readonly tagName: string) {}

  addEventListener(type: string, listener: EventListener, capture: boolean) {
    if (!capture) this.listeners.set(type, listener);
  }

  appendChild(child: Host) {
    child.parentNode = this;
    this.children.push(child);
  }

  removeChild(child: Host) {
    this.children.splice(this.children.indexOf(child), 1);
  }

  setAttribute() {}
  removeAttribute() {}
  setPointerCapture() {}
}

const startDrag = mock((_path: string) => {});

let original: typeof import("../web/src/desktop.ts");

let saved: ReadonlyArray<readonly [string, PropertyDescriptor | undefined]> = [];

beforeAll(async () => {
  saved = ["window", "document", "location", "IS_REACT_ACT_ENVIRONMENT"].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: Object.assign(new EventTarget(), { HTMLIFrameElement: EventTarget }),
    location: testApiUrl(),
  });
  original = { ...(await import("../web/src/desktop.ts")) };
  await import("../web/src/views/Thumbnail.tsx");
  mock.module("../web/src/desktop.ts", () => ({ ...original, desktop: { startDrag } }));
  Object.assign(globalThis, {
    document: Object.assign(new EventTarget(), { createElement: (name: string) => new Host(name) }),
  });
});

afterAll(() => {
  mock.module("../web/src/desktop.ts", () => original);

  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

async function mount(initialOption: boolean) {
  const { Thumbnail } = await import("../web/src/views/Thumbnail.tsx");
  const { ItemPointerProvider } = await import("../web/src/components/item-pointer-provider.tsx");
  const hooks = await import("../web/src/hooks.ts");
  using live = spyOn(hooks, "useLive");
  live.mockReturnValue({ state: LiveState.Loading(), data: undefined, reload() {}, setData() {} });
  const host = new Host("div");
  const container: Pick<HTMLElement, "nodeType" | "tagName"> = host;
  // SAFETY: The host implements only the DOM operations this tree uses.
  const root = createRoot(container as HTMLElement);

  const children = createElement(Thumbnail, {
    item,
    pointer: { kind: "item", item: { id: item.id, created: item.created } },
  });

  const scope = { children };
  await act(() => root.render(createElement(ItemPointerProvider, scope)));
  startDrag.mockClear();

  let altKey = initialOption;

  function fire(
    type: string,
    clientX = 10,
    dataTransfer?: Pick<DataTransfer, "clearData" | "setData">,
  ) {
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      pointerId: 1,
      button: 0,
      altKey,
      clientX,
      clientY: 10,
      dataTransfer,
    });

    Object.defineProperty(event, "target", { value: host.children[0] });
    host.listeners.get(type)?.(event);

    return event;
  }

  function press(option: boolean) {
    altKey = option;
    fire("pointerdown");

    return fire("mousedown");
  }

  press(initialOption);

  return {
    fire,
    press,
    [Symbol.asyncDispose]: async () => {
      await act(() => root.unmount());
    },
  };
}

test("Option-drag exports the file once without HTML dragstart or navigating", async () => {
  await using thumbnail = await mount(true);
  thumbnail.fire("pointermove", 15);
  thumbnail.fire("pointermove", 30);
  thumbnail.fire("pointerup", 30);
  expect(startDrag.mock.calls).toEqual([["items/intro/film.mp4"]]);
  expect(thumbnail.fire("click", 30).defaultPrevented).toBe(true);
});

test("slight movement during an Option-click leaves the link alone", async () => {
  await using thumbnail = await mount(true);
  thumbnail.fire("pointermove", 12);
  thumbnail.fire("pointerup", 12);
  expect(thumbnail.fire("click", 12).defaultPrevented).toBe(false);
  expect(startDrag).not.toHaveBeenCalled();
});

test.each(["on first press", "after export without pointerup"])(
  "plain drag carries a reference %s",
  async (scenario) => {
    const priorExport = scenario === "after export without pointerup";
    await using thumbnail = await mount(priorExport);

    if (priorExport) {
      thumbnail.fire("pointermove", 20);
      expect(startDrag.mock.calls).toEqual([["items/intro/film.mp4"]]);
      startDrag.mockClear();
      expect(thumbnail.press(false).defaultPrevented).toBe(false);
    }

    thumbnail.fire("pointermove", 20);
    const data = new Map<string, string>();
    thumbnail.fire("dragstart", 20, {
      clearData: () => data.clear(),
      setData: (type: string, value: string) => data.set(type, value),
    });
    expect(data.has("application/x-cutfac-pointer")).toBe(true);
    expect(startDrag).not.toHaveBeenCalled();
  },
);
