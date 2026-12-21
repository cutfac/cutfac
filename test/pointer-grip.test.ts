import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act, createElement, createRef, Fragment, useEffect, useRef } from "react";
import { toast } from "sonner";

import { sceneId } from "../src/core/sceneSchema.ts";
import type { ItemPointer } from "../web/src/api.ts";
import type { ComposerProps } from "../web/src/components/editor/composer.tsx";
import type { CommandDialog } from "../web/src/components/ui/command.tsx";
import { en } from "../web/src/i18n/en.tsx";
import { EditorContext } from "../web/src/lib/editor-context.ts";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import { LiveState } from "../web/src/lib/live.ts";
import { handPointer, takeHandedPointers } from "../web/src/lib/pointer-handoff.ts";
import { request } from "./boardRequests.ts";
import { episode } from "./editorTabsSupport.ts";
import {
  Host,
  file,
  mime,
  mount,
  noop,
  pointer,
  restorePointerDragHost,
  setupPointerDragHost,
  transfer,
  video,
} from "./itemPointerDragSupport.ts";
import "./renderEnglish.ts";

class EditorNode extends Host {
  hasAttribute(name: string) {
    return this.attrs.has(name);
  }

  focus() {
    Object.assign(document, { activeElement: this });
  }

  getRootNode() {
    return this.ownerDocument;
  }

  insertBefore(child: Host, before: Host) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.splice(this.children.indexOf(before), 0, child);
  }
}

const saved = new Map<string, PropertyDescriptor | undefined>();

beforeAll(async () => {
  await setupPointerDragHost();

  for (const key of ["HTMLElement", "requestAnimationFrame"])
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));

  const animation = {
    requestAnimationFrame: (frame: FrameRequestCallback) =>
      setTimeout(() => frame(performance.now()), 0),
    cancelAnimationFrame: clearTimeout,
  };

  Object.assign(globalThis, { HTMLElement: Host, ...animation });
  Object.assign(window, { Element: Host, HTMLElement: Host, ...animation });
  Object.assign(ResizeObserver.prototype, { disconnect: noop });
  Object.assign(document, { createElement: (name: string) => new EditorNode(name.toUpperCase()) });
});

afterAll(() => {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }

  restorePointerDragHost();
});

const film = { output: "clip.mp4", editing: false, preview: false, planning: false };

const item = episode("opening");

const region = { at: 4, x: 0.1, y: 0.2, w: 0.3, h: 0.4 };

function take(id: string) {
  const taken: ItemPointer[] = [];
  takeHandedPointers(id, (incoming) => taken.push(...incoming))();

  return taken;
}

async function editor() {
  const { Composer } = await import("../web/src/components/editor/composer.tsx");
  const { ItemPointerProvider } = await import("../web/src/components/item-pointer-provider.tsx");
  const hooks = await import("../web/src/hooks.ts");
  const data = [video, { ...video, id: item.id }];
  const live = spyOn(hooks, "useLive");
  live.mockReturnValue({ state: LiveState.Loaded({ data }), data, reload: noop, setData: noop });
  const session = new EditorSession();
  session.rememberItem(item);
  const board = await mount();

  async function show(props: Partial<ComposerProps> = {}) {
    const composer = createElement(Composer, {
      item,
      selectionFilm: film,
      revision: "saved",
      media: undefined,
      hasContent: true,
      target: { start: 3, end: 5 },
      statuses: undefined,
      agent: "queue",
      picks: { claude: {}, codex: {}, opencode: {}, queue: {} },
      onPick: noop,
      running: false,
      steering: false,
      prompt: { answering: false, suggestion: Option.none() },
      files: { paths: [], uploading: 0, add: noop, attach: noop, detach: noop, clear: noop },
      onItem: noop,
      onRun: noop,
      onClearTarget: noop,
      onStop: noop,
      inputRef: createRef<HTMLTextAreaElement>(),
      reuse: createRef<(text: string) => void>(),
      ...props,
    });

    const scope = { children: createElement(EditorContext, { value: session }, composer) };
    await board.show(createElement(ItemPointerProvider, scope));
  }

  return {
    show,
    session,
    host: board.host,
    grip: () => board.host.querySelector(`[aria-label="${en.pointers.grip}"]`),
    async [Symbol.asyncDispose]() {
      try {
        await board[Symbol.asyncDispose]();
      } finally {
        live.mockRestore();
      }
    },
  };
}

test("the grip explains why an unsaved, previewed, temporary or non-film selection can't leave", async () => {
  await using view = await editor();
  const variants = request("options", 1, { variants: { wanted: 2, saved: [] } });

  const cases: [Partial<ComposerProps>, keyof typeof en.pointers.gripOff][] = [
    [{ selectionFilm: { ...film, editing: true } }, "unsaved"],
    [{ revision: undefined }, "unsaved"],
    [{ selectionFilm: { ...film, preview: true }, revision: undefined }, "preview"],
    [{ item: { ...item, doc: { ...item.doc, feedback: [variants] } } }, "variants"],
    [{ selectionFilm: { ...film, output: undefined }, revision: undefined }, "noFilm"],
    [{ selectionFilm: { ...film, planning: true } }, "noFilm"],
  ];

  for (const [props, reason] of cases) {
    await view.show(props);
    const grip = view.grip();
    expect(grip?.getAttribute("aria-description")).toBe(en.pointers.gripOff[reason]);
    expect(grip?.getAttribute("aria-disabled")).toBe("true");
    expect(grip?.getAttribute("disabled")).toBeNull();
    expect(grip?.getAttribute("tabindex")).not.toBe("-1");
    expect(grip?.getAttribute("draggable")).not.toBe("true");
  }
});

test("dragging a saved range, a frame at zero and a box takes fresh keys and the shown revision", async () => {
  await using view = await editor();
  const capture = await import("../web/src/lib/frame-capture.ts");
  const { frameUrl } = await import("../web/src/lib/pointer-frames.ts");
  using frames = spyOn(capture, "captureFrame");
  frames.mockResolvedValue(Option.some(new Blob(["frame"])));
  const keys = new Set<string>();
  const variants = request("other", 1, { media: "other.mp4", variants: { wanted: 2, saved: [] } });

  for (const [target, selection] of [
    [
      { start: 3, end: 5 },
      { timecode: 3, end: 5 },
    ],
    [{ start: 0 }, { timecode: 0 }],
    [{ region }, { region }],
  ] as const) {
    await view.show({ target, item: { ...item, doc: { ...item.doc, feedback: [variants] } } });
    const grip = view.grip();
    expect(grip?.getAttribute("draggable")).toBe("true");
    const drag = transfer();
    await view.host.fire("dragstart", grip!, drag);
    const payload = JSON.parse(drag.getData(mime));
    expect(payload.pointer).toEqual({
      kind: "item",
      item: { id: item.id, created: item.doc.created },
      part: { key: expect.any(String), revision: "saved", ...selection },
    });
    keys.add(payload.pointer.part.key);
    expect(Option.isSome(frameUrl(payload.pointer.part.key))).toBe(true);
    await view.host.fire("dragend", grip!, drag);
    expect(Option.isNone(frameUrl(payload.pointer.part.key))).toBe(true);
  }

  expect(keys.size).toBe(3);
  expect(frames).toHaveBeenCalledTimes(3);
  expect(frames).toHaveBeenCalledWith(view.session.player);
});

test("a prevented drag never retains the captured frame", async () => {
  await using view = await editor();
  const capture = await import("../web/src/lib/frame-capture.ts");
  const { frameUrl } = await import("../web/src/lib/pointer-frames.ts");
  using frames = spyOn(capture, "captureFrame");
  frames.mockResolvedValue(Option.some(new Blob(["frame"])));
  await view.show();
  const drag = transfer();
  const event = new Event("dragstart", { bubbles: true, cancelable: true });
  event.preventDefault();
  await view.host.dispatch(event, view.grip()!, { dataTransfer: drag });
  expect(Option.isNone(frameUrl(JSON.parse(drag.getData(mime)).pointer.part.key))).toBe(true);
});

test("dropping a part in its own composer keeps the draft empty and explains the selection", async () => {
  await using view = await editor();
  await view.show();
  const before = toast.getHistory().length;
  const drag = transfer();
  await view.host.fire("dragstart", view.grip()!, drag);
  await view.host.fire("drop", view.host.querySelector('[data-slot="dropzone"]')!, drag);
  expect(view.session.get("pointers")).toEqual([]);
  expect(toast.getHistory().slice(before)).toMatchObject([{ title: en.pointers.selfSelection }]);
});

function InlineDialog({
  open,
  children,
  onOpenChangeComplete,
}: Parameters<typeof CommandDialog>[0]) {
  const previous = useRef(open);

  useEffect(() => {
    if (previous.current && !open) onOpenChangeComplete?.(false);
    previous.current = open;
  }, [open, onOpenChangeComplete]);

  return createElement(
    "div",
    { role: "dialog", "data-open": open ? "" : undefined, hidden: !open },
    open && children,
  );
}

test("the pill menu captures before picking, excludes the source, and returns focus after closing", async () => {
  await using view = await editor();
  const command = await import("../web/src/components/ui/command.tsx");
  const menu = await import("../web/src/components/ui/dropdown-menu.tsx");
  const { frameUrl, releaseFrame } = await import("../web/src/lib/pointer-frames.ts");
  using content = spyOn(menu, "DropdownMenuContent");
  using action = spyOn(menu, "DropdownMenuItem");
  content.mockImplementation(({ children }) => createElement(Fragment, null, children));
  action.mockImplementation(({ children, onClick }) =>
    createElement("div", { role: "menuitem", onClick }, children),
  );
  using dialog = spyOn(command, "CommandDialog");
  dialog.mockImplementation(InlineDialog);
  const capture = await import("../web/src/lib/frame-capture.ts");
  using frames = spyOn(capture, "captureFrame");
  frames.mockResolvedValue(Option.some(new Blob(["menu frame"])));
  await view.show();
  const trigger = view.host.querySelector(`[aria-label="${en.pointers.menu}"]`)!;
  await view.host.dispatch(new Event("click", { bubbles: true }), trigger);
  expect(frames).toHaveBeenCalledTimes(1);
  await view.show({ target: { start: 8 }, revision: "newer" });
  await view.host.dispatch(
    new Event("click", { bubbles: true }),
    view.host.querySelector('[role="menuitem"]')!,
  );
  expect(
    view.host.querySelectorAll('[role="option"]').map((row) => row.getAttribute("data-value")),
  ).toEqual([video.id]);
  await view.host.search(video.id);
  await view.host.key("Enter", 13);
  expect(location.hash).toBe("#/item/intro");
  const taken = take(video.id);
  expect(taken).toMatchObject([
    { item: { id: item.id }, part: { revision: "saved", timecode: 3, end: 5 } },
  ]);
  const key = taken[0]!.part!.key;
  expect(Option.isSome(frameUrl(key))).toBe(true);
  releaseFrame(key);
  expect(document.activeElement?.tagName).toBe("TEXTAREA");
});

test("an interrupted picker stays closed after the film is saved again", async () => {
  await using view = await editor();
  const command = await import("../web/src/components/ui/command.tsx");
  using dialog = spyOn(command, "CommandDialog");
  dialog.mockImplementation(InlineDialog);
  const open = () => view.host.querySelector('[role="dialog"][data-open]') !== null;
  await view.show();
  await view.host.dispatch(new Event("click", { bubbles: true }), view.grip()!);
  expect(open()).toBe(true);
  await view.show({ revision: undefined });
  expect(open()).toBe(false);
  await view.show();
  expect(open()).toBe(false);
});

test("a scene cannot export a selection or choose its parent in the normal picker", async () => {
  await using view = await editor();
  const command = await import("../web/src/components/ui/command.tsx");
  const picker = await import("../web/src/components/item-pointer-picker.tsx");
  using dialog = spyOn(command, "CommandDialog");
  using menu = spyOn(picker, "AttachMenu");
  dialog.mockImplementation(InlineDialog);
  await view.show({ item: episode(sceneId(item.id, "abcd1234", 1)) });
  await act(() => menu.mock.calls[0]![0].choose?.());
  expect(
    view.host.querySelectorAll('[role="option"]').map((row) => row.getAttribute("data-value")),
  ).toEqual([video.id]);
  expect(view.grip()).toBeNull();
  expect(view.host.querySelector(`[aria-label="${en.pointers.menu}"]`)).toBeNull();
});

test("a waiting hand-off reveals chat exactly once when a cleared editor is hydrated", async () => {
  await using view = await editor();
  const onReveal = mock(noop);
  view.session.clearView();
  handPointer(item.id, pointer);
  await view.show({ onReveal });
  expect(onReveal).not.toHaveBeenCalled();
  await act(() => view.session.rememberItem(item));
  expect(onReveal).toHaveBeenCalledTimes(1);
});

test("a part in the draft still leaves the whole video available in the attachment picker", async () => {
  await using view = await editor();
  const command = await import("../web/src/components/ui/command.tsx");
  const picker = await import("../web/src/components/item-pointer-picker.tsx");
  using dialog = spyOn(command, "CommandDialog");
  using menu = spyOn(picker, "AttachMenu");
  dialog.mockImplementation(InlineDialog);
  const selection = { ...pointer, part: { key: "first", revision: "saved", timecode: 0 } };
  view.session.set("pointers", [{ token: "part", pointer: selection }]);
  await view.show();
  await act(() => menu.mock.calls[0]![0].choose?.());
  await view.host.search(video.id);
  await view.host.key("Enter", 13);
  expect(view.session.get("pointers").map((entry) => entry.pointer)).toEqual([selection, pointer]);
});

async function navigation() {
  const { EditorTabs } = await import("../web/src/components/editor/tab-bar.tsx");
  const { AppSidebar } = await import("../web/src/components/app-sidebar.tsx");
  const { ItemPointerProvider } = await import("../web/src/components/item-pointer-provider.tsx");
  const sidebar = await import("../web/src/components/ui/sidebar-provider.tsx");
  const hooks = await import("../web/src/hooks.ts");
  const live = spyOn(hooks, "useLive");
  const menu = spyOn(sidebar, "useSidebar");
  menu.mockReturnValue({
    state: "expanded",
    open: true,
    openMobile: false,
    isMobile: false,
    setOpen: noop,
    setOpenMobile: noop,
    toggleSidebar: noop,
  });
  const sessions = new EditorSessions();
  const scene = sceneId("destination", "abcd1234", 2);
  sessions.activate(scene);
  sessions.activate(video.id);

  const data = [video, { ...video, id: "destination" }].map((entry) => ({
    ...entry,
    status: "drafting" as const,
  }));

  live.mockReturnValue({ state: LiveState.Loaded({ data }), data, reload: noop, setData: noop });
  const board = await mount();
  const tabs = createElement(EditorTabs, { key: "tabs", sessions, route: video.id });

  const rows = createElement(AppSidebar, {
    key: "rows",
    sessions,
    ws: undefined,
    view: "item",
    id: video.id,
    plan: { state: LiveState.Loading(), data: undefined, reload: noop, setData: noop },
    width: 224,
    onWidth: noop,
    collapsible: "icon",
  });

  location.hash = "#/item/intro";
  const scope = { children: [tabs, rows] };
  await board.show(createElement(ItemPointerProvider, scope));
  const { host } = board;
  const source = host.querySelector('[data-tab="intro"]')!.querySelector('[draggable="true"]')!;

  const row = (id: string) =>
    host.querySelector(`[data-sidebar="menu-button"][href="#/item/${id}"]`)!;

  async function fire(type: string, target: Host, dataTransfer: ReturnType<typeof transfer>) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer });
    Object.defineProperty(event, "target", { value: target });
    await act(() => {
      document.dispatchEvent(event);
    });

    return type === "dragover" ? event : host.dispatch(event, target);
  }

  return {
    row,
    tab: (id: string) => host.querySelector(`[data-tab="${id}"]`)!,
    async drag(part?: ItemPointer["part"]) {
      const drag = transfer();
      await host.fire("dragstart", source, drag);

      if (part) {
        const payload = JSON.parse(drag.getData(mime));
        drag.setData(mime, JSON.stringify({ ...payload, pointer: { ...pointer, part } }));
      }

      return drag;
    },
    over: (target: Host, drag: ReturnType<typeof transfer>) => fire("dragover", target, drag),
    async drop(target: Host, drag: ReturnType<typeof transfer>) {
      const over = await fire("dragover", target, drag);
      const result = drag.dropEffect === "none" ? over : await fire("drop", target, drag);
      await fire("dragend", source, drag);

      return result;
    },
    async [Symbol.asyncDispose]() {
      await board[Symbol.asyncDispose]();
      live.mockRestore();
      menu.mockRestore();
      sessions.dispose();
    },
  };
}

const part = { key: "selection", revision: "shown", timecode: 3, end: 5 };

for (const destination of ["tab", "row"] as const) {
  test(`${destination} drops navigate to the video itself with the reference and ignore files`, async () => {
    await using nav = await navigation();
    const target = nav[destination]("destination");
    const files = transfer();
    files.items.push(file);
    files.dropEffect = "copy";
    expect((await nav.drop(target, files)).defaultPrevented).toBe(false);
    const selection = destination === "tab" ? part : undefined;
    await nav.drop(target, await nav.drag(selection));
    expect(location.hash).toBe("#/item/destination");
    expect(take("destination")).toEqual([selection ? { ...pointer, part } : pointer]);
  });
}

for (const [kind, selection, title] of [
  ["selection", part, en.pointers.selfSelection],
  ["whole video", undefined, en.pointers.self],
] as const) {
  test(`a ${kind} dropped on its own tab or row explains the refusal without attaching or navigating`, async () => {
    await using nav = await navigation();
    const before = toast.getHistory().length;
    location.hash = "#/item/destination";
    await nav.drop(nav.tab(video.id), await nav.drag(selection));
    await nav.drop(nav.row(video.id), await nav.drag(selection));
    expect(toast.getHistory().slice(before)).toMatchObject([{ title }, { title }]);
    expect(take(video.id)).toEqual([]);
    expect(location.hash).toBe("#/item/destination");
  });
}

test("the source tab and row accept drops for feedback but only other videos light up", async () => {
  await using nav = await navigation();
  const drag = await nav.drag();
  const sourceRow = nav.row(video.id).closest("[data-pointer-target]")!;

  for (const target of [nav.tab(video.id), nav.row(video.id)]) {
    const event = await nav.over(target, drag);
    expect(event.defaultPrevented).toBe(true);
    expect(drag.dropEffect).toBe("copy");
    expect(nav.tab(video.id).getAttribute("data-drag")).toBeNull();
    expect(sourceRow.getAttribute("data-drag")).toBeNull();
    expect(nav.tab("destination").getAttribute("data-drag")).toBe("near");
  }
});
