import { expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act, createElement, createRef, type ComponentProps, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

import type { Delivery, ItemPointer, ItemSummary } from "../web/src/api.ts";
import type { RequestActions } from "../web/src/components/editor/request-actions.ts";
import { en } from "../web/src/i18n/en.tsx";
import { LiveState } from "../web/src/lib/live.ts";
import { testApiUrl } from "./boardApiLocation.ts";
import { itemWith, request } from "./boardRequests.ts";
import {
  Host,
  mount,
  pointer as dragged,
  restorePointerDragHost,
  setupPointerDragHost,
  transfer,
} from "./itemPointerDragSupport.ts";
import { renderEnglish } from "./renderEnglish.ts";

async function loadChat() {
  const window = Object.getOwnPropertyDescriptor(globalThis, "window");
  const location = Object.getOwnPropertyDescriptor(globalThis, "location");

  try {
    Object.assign(globalThis, { window: new EventTarget(), location: testApiUrl() });

    return {
      composer: await import("../web/src/components/editor/composer-box.tsx"),
      chat: await import("../web/src/components/editor/request.tsx"),
      input: await import("../web/src/components/ui/input-group.tsx"),
      dropzone: await import("../web/src/components/ui/dropzone.tsx"),
      hooks: await import("../web/src/hooks.ts"),
      i18n: await import("../web/src/i18n/index.ts"),
    };
  } finally {
    if (window) Object.defineProperty(globalThis, "window", window);
    else Reflect.deleteProperty(globalThis, "window");

    if (location) Object.defineProperty(globalThis, "location", location);
    else Reflect.deleteProperty(globalThis, "location");
  }
}

const { chat, composer, input, dropzone, hooks, i18n } = await loadChat();

const attached = (id: string): ItemPointer => ({ kind: "item", item: { id, created: "before" } });

const noop = () => {};

test("native dragover allows a video only on a pointer target and leaves file drags alone", async () => {
  const { trackPointerDrag } = await import("../web/src/lib/drop-guard.ts");

  const saved = ["document", "window", "Element"].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );

  const page = new EventTarget();
  const view = Object.assign(new EventTarget(), { document: page });
  const hover: (string | null)[] = [];

  class Target {
    nodeType = 1;
    dataset = { pointerTarget: "composer" };
    closest() {
      return this;
    }
  }

  const composerTarget = new Target();

  function drag(type: string, target: Target | null, types: string[]) {
    const dataTransfer = { types, dropEffect: "move" };

    const event = Object.assign(new Event(type, { cancelable: true, bubbles: true }), {
      dataTransfer,
    });

    Object.defineProperty(event, "target", { value: target });
    const stopped: boolean[] = [];
    page.addEventListener(type, (e) => stopped.push(e.cancelBubble), { once: true });
    page.dispatchEvent(event);

    return [event.defaultPrevented, dataTransfer.dropEffect, stopped[0]];
  }

  Object.assign(globalThis, { document: page, window: view, Element: Target });
  const pointer = ["application/x-cutfac-pointer"];
  let stop = noop;

  try {
    stop = trackPointerDrag((target) => hover.push(target));

    for (const type of ["dragenter", "dragover"]) {
      expect(drag(type, composerTarget, ["Files"])).toEqual([false, "move", false]);
      expect(drag(type, null, pointer)).toEqual([true, "none", true]);
      expect(drag(type, composerTarget, pointer)).toEqual([true, "copy", true]);
      expect(drag(type, composerTarget, [...pointer, "Files"])).toEqual([true, "copy", true]);
    }

    const blur = new Event("blur");
    Object.defineProperty(blur, "target", { value: composerTarget });
    view.dispatchEvent(blur);
    const afterFieldBlur = hover.at(-1);
    drag("dragover", composerTarget, pointer);
    page.dispatchEvent(new Event("pointermove"));
    const afterLostDrag = hover.at(-1);
    drag("dragover", composerTarget, pointer);
    view.dispatchEvent(new Event("blur"));
    expect([afterFieldBlur, afterLostDrag, hover.at(-1)]).toEqual(["composer", null, null]);
  } finally {
    stop();

    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

function renderComposer(props: Partial<ComponentProps<typeof composer.ComposerBox>>) {
  return renderEnglish(
    createElement(composer.ComposerBox, {
      scope: "whole",
      ideas: false,
      target: {},
      onClearTarget: noop,
      body: "Try this",
      onBody: noop,
      onIdea: noop,
      placeholder: "",
      chips: null,
      pointerInput: {
        ownerId: "owner",
        pointers: [attached("source")],
        onAdd: noop,
        onRemove: noop,
      },
      onFiles: noop,
      ready: true,
      sending: false,
      followUp: "steer",
      onSend: noop,
      onStop: Option.some(noop),
      versions: 1,
      onVersions: noop,
      statuses: undefined,
      agent: "codex",
      picks: { codex: {}, claude: {}, opencode: {}, antigravity: {}, queue: {} },
      onPick: noop,
      inputRef: createRef<HTMLTextAreaElement>(),
      ...props,
    }),
  );
}

test("pointer targets in another window do not share the main Element prototype", async () => {
  const { pointerTarget } = await import("../web/src/lib/drop-guard.ts");
  const event = new Event("dragover");

  const target = {
    nodeType: 1,
    closest: (selector: string) =>
      selector === "[data-pointer-target]" ? { dataset: { pointerTarget: "child" } } : null,
  };

  Object.defineProperty(event, "target", { value: target });
  await setupPointerDragHost();

  try {
    // SAFETY: pointerTarget only reads the event target.
    expect(pointerTarget(event as DragEvent)).toBe("child");
  } finally {
    restorePointerDragHost();
  }
});

test("a pointer drag can cross windows, drop or cancel in the child, and unregister", async () => {
  await setupPointerDragHost();

  try {
    const { ItemPointerProvider, usePointerDragWindow, usePointerDrag, usePointerDrop } =
      await import("../web/src/components/item-pointer-provider.tsx");

    using live = spyOn(hooks, "useLive");
    live.mockReturnValue({
      state: LiveState.Loading(),
      data: undefined,
      reload: noop,
      setData: noop,
    });
    await using board = await mount();
    const child = Object.assign(new EventTarget(), { document: new EventTarget() });
    const portal = new Host("div");
    const container: Pick<Element, "nodeType"> = portal;
    const drops: ItemPointer[] = [];

    const view: EventTarget = child;

    function Targets({ registered }: { registered: boolean }) {
      // SAFETY: The fake window and its document implement native event registration.
      usePointerDragWindow(registered ? (view as Window) : undefined);
      const start = usePointerDrag();
      const local = usePointerDrop(noop);
      const remote = usePointerDrop((value) => drops.push(value));

      return createElement(
        "div",
        {
          ...local.props,
          "data-drag": local.drag,
          onDragStart: (e: React.DragEvent) => start(e, dragged),
        },
        createPortal(
          createElement("div", { ...remote.props, "data-drag": remote.drag }),
          // SAFETY: Host supports React's delegated events and portal children.
          container as Element,
        ),
      );
    }

    const show = (registered: boolean) =>
      board.show(createElement(ItemPointerProvider, null, createElement(Targets, { registered })));

    await show(true);
    const local = board.host.children[0]!;
    const remote = portal.children[0]!;
    const drag = transfer();
    const start = () => board.host.fire("dragstart", local, drag);

    const fire = (type: string, here = false) =>
      act(() => {
        const event = Object.assign(new Event(type, { cancelable: true }), {
          dataTransfer: drag,
          relatedTarget: null,
        });

        Object.defineProperty(event, "target", { value: here ? local : remote });
        (here ? document : child.document).dispatchEvent(event);
      });

    await start();
    await fire("dragover", true);
    await fire("dragenter");
    await act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(remote.getAttribute("data-drag")).toBe("over");
    await fire("dragover");
    expect(remote.getAttribute("data-drag")).toBe("over");
    await fire("drop");
    await portal.fire("drop", remote, drag);
    expect(drops).toEqual([dragged]);

    for (const end of ["dragend", "pointermove"]) {
      await fire("dragover", true);
      expect(local.getAttribute("data-drag")).toBeNull();
      await start();
      await fire("dragover", true);
      expect(local.getAttribute("data-drag")).toBe("over");
      await fire(end);
      expect(local.getAttribute("data-drag")).toBeNull();
    }

    // A window that only receives can go away mid-drag; the drag where it began carries on.
    await start();
    await fire("dragover", true);
    expect(local.getAttribute("data-drag")).toBe("over");
    await show(false);
    expect(local.getAttribute("data-drag")).toBe("over");

    await start();
    await fire("dragover");
    expect(remote.getAttribute("data-drag")).toBeNull();
  } finally {
    restorePointerDragHost();
  }
});

test("a Korean name spelled either way points at the one video it names", async () => {
  const { attachPointer, attachAndOpen } =
    await import("../web/src/components/item-pointer-provider.tsx");

  // macOS hands the same folder back composed on one route and decomposed on another.
  const composed = "겨울휴가";
  const decomposed = composed.normalize("NFD");
  const added: ItemPointer[] = [];

  const none: ItemPointer[] = [];

  const base = {
    pointers: none,
    onAdd: (value: ItemPointer) => {
      added.push(value);
    },
    onRemove: noop,
  };

  expect(composed).not.toBe(decomposed);

  attachPointer(
    { ...base, ownerId: composed },
    { kind: "item", item: { id: decomposed, created: "before" } },
  );

  expect(added).toEqual([]);
  expect(attachAndOpen(composed, { kind: "item", item: { id: decomposed } })).toBe(false);

  // Attached once already, spelled the other way, it doesn't come along twice.
  const elsewhere = { ...base, ownerId: "owner", pointers: [attached(composed)] };

  attachPointer(elsewhere, { kind: "item", item: { id: decomposed, created: "before" } });
  expect(added).toEqual([]);

  // Two videos known to have been made at different times stay two videos.
  attachPointer(elsewhere, { kind: "item", item: { id: decomposed, created: "later" } });
  expect(added).toEqual([{ kind: "item", item: { id: decomposed, created: "later" } }]);

  // Letters still have to match, since a case-sensitive disk keeps `Intro` and `intro` apart.
  attachPointer(
    { ...base, ownerId: "owner", pointers: [attached("Intro")] },
    { kind: "item", item: { id: "intro", created: "before" } },
  );

  expect(added.at(-1)).toEqual({ kind: "item", item: { id: "intro", created: "before" } });
});

test("the composer queues video references on both Enter shortcuts but not on IME confirmation", () => {
  using field = spyOn(input, "InputGroupTextarea");
  const sent: Delivery[] = [];
  const html = renderComposer({ onSend: (mode) => sent.push(mode) });

  function enter(isComposing: boolean, keyCode: number, metaKey = false) {
    // SAFETY: The composer reads only the key, modifiers, IME state and preventDefault.
    const key = {
      key: "Enter",
      keyCode,
      metaKey,
      nativeEvent: { isComposing },
      preventDefault: noop,
    } as KeyboardEvent<HTMLTextAreaElement>;

    field.mock.calls[0]?.[0].onKeyDown?.(key);
  }

  enter(true, 13);
  enter(false, 229);
  expect(sent).toEqual([]);
  enter(false, 13);
  enter(false, 13, true);
  expect(sent).toEqual(["queue", "queue"]);
  expect(html).toContain(en.pointers.wait);
  expect(html).not.toContain(en.composer.delivery.steer);
});

test("a New video composer advertises starting a video, not attaching to an existing request", () => {
  using zone = spyOn(dropzone, "Dropzone");
  renderComposer({ scope: "new", pointerInput: { pointers: [], onAdd: noop, onRemove: noop } });
  renderComposer({});
  expect(zone.mock.calls.map(([props]) => props.pointerLabel)).toEqual([
    "Start a new video from this one",
    "Attach as a reference for this request",
  ]);
});

test("a queued reference keeps the scene editor's prompt", () => {
  const html = renderComposer({ body: "", followUp: "queue", placeholder: en.scenes.prompt });
  expect(html).toContain(`placeholder="${en.scenes.prompt}"`);
  expect(html).toContain(en.pointers.wait);
});

function messages() {
  const feedback = request("root", 1, {
    status: "resolved",
    attachments: ["references/script.txt"],
    pointers: [attached("gone")],
    pointerObservations: [{ id: "gone", title: "Old intro" }],
    followUps: [
      request("reply", 2, {
        pointers: [attached("reused")],
        pointerObservations: [{ id: "reused", title: "Old ending" }],
      }),
    ],
  });

  // SAFETY: Rendering a resolved request invokes none of its actions.
  const actions = { film: undefined, reuse: { current: null } } as RequestActions;

  return createElement(chat.Request, {
    item: itemWith([feedback]),
    feedback,
    number: 1,
    ahead: undefined,
    live: Option.none(),
    statuses: undefined,
    busy: false,
    onResolve: noop,
    actions,
  });
}

test("sent video references line up with the user's files, including on replies", () => {
  using locale = spyOn(i18n, "useLocale");
  locale.mockReturnValue("en");
  const aligned: string[] = [];

  new HTMLRewriter()
    .on(".justify-end [title]", {
      element(element) {
        aligned.push(element.getAttribute("title") ?? "");
      },
    })
    .transform(renderEnglish(messages()));

  expect(aligned).toContain("references/script.txt");
  expect(aligned).toContainEqual(expect.stringContaining("Old intro"));
  expect(aligned).toContainEqual(expect.stringContaining("Old ending"));
});

test("sent root and follow-up chips keep their seen titles when a video is gone or replaced", async () => {
  using locale = spyOn(i18n, "useLocale");
  locale.mockReturnValue("en");
  const message = messages();

  const loading = renderEnglish(message);
  expect(loading).toContain("Old intro");
  expect(loading).toContain("Old ending");
  expect(loading).not.toContain(en.pointers.missing);

  const { ItemPointerProvider } = await import("../web/src/components/item-pointer-provider.tsx");

  const data: ItemSummary[] = [
    {
      id: "reused",
      created: "after",
      revision: "reused",
      title: "Do not substitute",
      dir: "items/reused",
      media: [],
      status: "archived",
      updatedAt: 2,
      requests: [],
      questions: 0,
      openFeedback: 0,
      approvals: 0,
      running: false,
    },
  ];

  using live = spyOn(hooks, "useLive");
  const board = createElement(ItemPointerProvider, null, message);
  const last = data.map((entry) => ({ ...entry, created: "before", title: "Last known ending" }));
  live.mockReturnValue({
    data: last,
    state: LiveState.Failed({ error: "offline", last: Option.some(last) }),
    reload: noop,
    setData: noop,
  });
  const offline = renderEnglish(board);
  expect(offline).not.toContain(en.pointers.missing);
  expect(offline).toContain("Last known ending");
  live.mockReturnValue({ data, state: LiveState.Loaded({ data }), reload: noop, setData: noop });
  const loaded = renderEnglish(board);
  expect(loaded).toContain("script.txt");
  expect(loaded).toContain("Old intro");
  expect(loaded).toContain("Old ending");
  expect(loaded).toContain(en.pointers.missing);
  expect(loaded).toContain(en.pointers.replaced);
  expect(loaded).not.toContain("Do not substitute");
  expect(loaded).not.toContain("Detach");
});
