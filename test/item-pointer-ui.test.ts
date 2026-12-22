import { expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { createElement, createRef, type ComponentProps, type KeyboardEvent } from "react";

import type { Delivery, ItemPointer, ItemSummary } from "../web/src/api.ts";
import type { RequestActions } from "../web/src/components/editor/request-actions.ts";
import { en } from "../web/src/i18n/en.tsx";
import { LiveState } from "../web/src/lib/live.ts";
import { testApiUrl } from "./boardApiLocation.ts";
import { itemWith, request } from "./boardRequests.ts";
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
  const view = new EventTarget();
  const hover: (string | null)[] = [];

  class Target {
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
      picks: { codex: {}, claude: {}, opencode: {}, queue: {} },
      onPick: noop,
      inputRef: createRef<HTMLTextAreaElement>(),
      ...props,
    }),
  );
}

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
