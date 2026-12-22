import { expect, spyOn, test } from "bun:test";

import { act, createElement, useEffect, useState } from "react";
import { createActor } from "xstate";

import type { Feedback, ItemDetail, ItemPointer } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { ITEM_POINTER_MIME } from "../web/src/lib/item-pointer.ts";
import { LiveState } from "../web/src/lib/live.ts";
import { storyMachine } from "../web/src/lib/story-machine.ts";
import {
  board as openBoard,
  main,
  stored,
  installFakeWindow,
  childWindow,
  FakeElement,
  type FakeNode,
} from "./canvasWindowDom.ts";
import { controller, page as storyPage } from "./canvasWindowPlanning.ts";
import { episode } from "./editorTabsSupport.ts";
import { noop, pointer, transfer } from "./itemPointerDragSupport.ts";

installFakeWindow();

const request: Feedback = {
  id: "plan",
  at: "2026-12-01T00:00:00.000Z",
  author: "user",
  status: "open",
  body: "Plan the door scene",
  creative: { kind: "board" },
};

const video = episode("video");

const item: ItemDetail = { ...video, doc: { ...video.doc, feedback: [request] } };

const board = () => openBoard(item);

function field(node: FakeElement): FakeElement | undefined {
  return node.localName === "textarea" ? node : node.children.map(field).find(Boolean);
}

/** The first node below `root` whose `attribute` holds `value`, as a user would point at it. */
function nodeWith(root: FakeElement, attribute: string, value?: string): FakeElement | undefined {
  const found = root.getAttribute(attribute);

  if (found !== null && (value === undefined || found.includes(value))) return root;

  return root.children.map((child) => nodeWith(child, attribute, value)).find(Boolean);
}

/** A drop area as the browser sees it: the guard reads which area an event landed on. */
function area(element: FakeElement) {
  return Object.assign(element, {
    closest: (selector: string) =>
      selector === "[data-pointer-target]"
        ? { dataset: { pointerTarget: element.getAttribute("data-pointer-target") } }
        : null,
  });
}

test("the detached story prompt attaches another video to the draft, refuses itself, and lets it go", async () => {
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { CanvasHost } = await import("../web/src/components/editor/canvas-window.tsx");
  const { StoryPrompt } = await import("../web/src/components/editor/story-prompt.tsx");

  const { ItemPointerProvider, usePointerDrag } =
    await import("../web/src/components/item-pointer-provider.tsx");

  const hooks = await import("../web/src/hooks.ts");
  using live = spyOn(hooks, "useLive");
  live.mockReturnValue({
    state: LiveState.Loading(),
    data: undefined,
    reload: noop,
    setData: noop,
  });

  const child = Object.assign(childWindow(), {
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: noop,
  });

  const actor = createActor(storyMachine).start();
  actor.send({ type: "select", target: { selected: [1] } });

  const prompt = createElement(StoryPrompt, {
    state: actor.getSnapshot(),
    dispatch: actor.send,
    submit: async () => true,
    attachments: [],
    agent: "claude",
    blocked: false,
    bounds: { x: 0, y: 0, width: 100, height: 100 },
  });

  function Source() {
    const start = usePointerDrag();

    return createElement("div", { onDragStart: (event: React.DragEvent) => start(event, source) });
  }

  let source = pointer;

  const view: Pick<Window, "focus"> = child;

  const props = {
    // SAFETY: CanvasHost renders the portal into the fake window's document.
    child: view as Window,
    children: createElement(ReactFlowProvider, null, prompt),
  };

  const content = createElement(
    ItemPointerProvider,
    null,
    createElement("div", null, createElement(Source), createElement(CanvasHost, props)),
  );

  const { session, unmount } = await controller(storyPage, item, false, true, content);

  try {
    const host = main.document.body.children.at(-1)!;
    const input = field(child.document.body)!;
    Object.assign(input, {
      closest(selector: string) {
        for (
          let node: FakeNode | null = input;
          node instanceof FakeElement;
          node = node.parentNode
        ) {
          if (selector === "[data-pointer-target]" && node.hasAttribute("data-pointer-target"))
            return { dataset: { pointerTarget: node.getAttribute("data-pointer-target") } };
        }

        return null;
      },
    });

    async function drop() {
      const dataTransfer = transfer();

      const fire = (type: string, target: FakeElement, root: EventTarget) =>
        act(() => {
          const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
            dataTransfer,
          });

          Object.defineProperty(event, "target", { value: target });
          root.dispatchEvent(event);
        });

      await fire("dragstart", host.children[0]!.children[0]!, host);
      await fire("dragover", input, child.document);
      expect(dataTransfer.dropEffect).toBe("copy");
      await fire("drop", input, child.document.body);
    }

    await drop();
    expect(session.get("pointers").map((entry) => entry.pointer)).toEqual([pointer]);
    expect(child.document.body.textContent).toContain(pointer.item.id);
    source = { ...pointer, item: { id: item.id } };
    await drop();
    expect(session.get("pointers").map((entry) => entry.pointer)).toEqual([pointer]);

    const detach = nodeWith(
      child.document.body,
      "aria-label",
      en.attachments.detach(pointer.item.id),
    )!;

    await act(() => {
      const event = new Event("click", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "target", { value: detach });
      child.document.body.dispatchEvent(event);
    });

    expect(session.get("pointers")).toEqual([]);
    expect(child.document.body.textContent).not.toContain(pointer.item.id);
  } finally {
    actor.stop();
    await unmount();
  }
});

test("the canvas window's own video can be dragged into the main window's request", async () => {
  const { CanvasHost, CanvasExit } = await import("../web/src/components/editor/canvas-window.tsx");

  const { ItemPointerProvider, PointerDropTarget } =
    await import("../web/src/components/item-pointer-provider.tsx");

  const hooks = await import("../web/src/hooks.ts");
  using live = spyOn(hooks, "useLive");
  live.mockReturnValue({
    state: LiveState.Loading(),
    data: undefined,
    reload: noop,
    setData: noop,
  });

  const child = childWindow();
  const view: Pick<Window, "focus"> = child;
  const dropped: ItemPointer[] = [];

  const receiver = {
    label: "Board",
    onPointerDrop: (value: ItemPointer) => {
      dropped.push(value);
    },
    children: createElement("p", null, "Board"),
  };

  let dock = noop;

  function Canvas() {
    const [detached, setDetached] = useState(true);

    useEffect(() => {
      dock = () => setDetached(false);
    }, []);

    const props = {
      // SAFETY: CanvasHost renders the portal into the fake window's document.
      child: detached ? (view as Window) : undefined,
      children: createElement(CanvasExit, { close: noop }),
    };

    return createElement(CanvasHost, props);
  }

  const content = createElement(
    ItemPointerProvider,
    null,
    createElement("div", null, createElement(PointerDropTarget, receiver), createElement(Canvas)),
  );

  const { unmount } = await controller(storyPage, item, false, true, content);

  try {
    const host = main.document.body.children.at(-1)!;
    const found = nodeWith(child.document.body, "aria-label", en.pointers.grip);
    const zone = area(nodeWith(host, "data-pointer-target")!);
    const dataTransfer = transfer();

    // The canvas window names the video it is open on, and that name is what the user drags.
    expect(found).toBeDefined();
    const grip = found!;

    expect(grip.textContent).toContain(item.doc.title);
    expect(grip.getAttribute("draggable")).toBe("true");

    const fire = (type: string, target: FakeElement, root: EventTarget) =>
      act(() => {
        const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          dataTransfer,
        });

        Object.defineProperty(event, "target", { value: target });
        root.dispatchEvent(event);
      });

    await fire("dragstart", grip, child.document.body);
    expect(dataTransfer.types).toContain(ITEM_POINTER_MIME);
    await fire("dragover", zone, main.document);
    expect(dataTransfer.dropEffect).toBe("copy");
    await fire("drop", zone, host);

    expect(dropped).toEqual([{ kind: "item", item: { id: item.id, created: item.doc.created } }]);

    // A drag from another board's session, or one left over from before, carries nothing in.
    dataTransfer.setData(
      ITEM_POINTER_MIME,
      JSON.stringify({ version: 1, session: "elsewhere", pointer }),
    );
    await fire("drop", zone, host);
    expect(dropped).toHaveLength(1);

    // Docking the canvas mid-drag takes the source away; the main window's drop area lets go too.
    await fire("dragstart", grip, child.document.body);
    await fire("dragover", zone, main.document);
    expect(zone.getAttribute("data-drag")).toBe("over");
    await act(() => dock());
    expect(zone.getAttribute("data-drag")).toBeNull();
  } finally {
    await unmount();
  }
});

test("with the canvas in its own window, the main window shows the editor beside it", async () => {
  const { ItemDock } = await import("../web/src/components/editor/planning-dock.tsx");
  const { useStoryPage } = await import("../web/src/components/editor/creative-page.ts");
  const { usePlanning } = await import("../web/src/components/editor/planning-context.ts");
  const { useEditorSession } = await import("../web/src/lib/editor-session.ts");
  const { session, render, unmount } = await board();
  const child = childWindow();
  const view: Pick<Window, "focus"> = child;
  const writers: unknown[] = [];

  function Chat() {
    writers.push(usePlanning()?.writer);

    return createElement("aside", null, "Editor chat");
  }

  function Dock({ detached }: { detached: boolean }) {
    const page = useStoryPage(item, useEditorSession().getRun());

    return createElement(ItemDock, {
      canvas: page && {
        page,
        item,
        onRun: session.setRun,
        agent: "claude",
        settings: {},
        busy: false,
      },
      // SAFETY: The canvas renders into the fake window's document.
      child: detached ? (view as Window) : undefined,
      detached,
      attention: false,
      stage: createElement("p", null, "Editor stage"),
      strips: {},
      chat: createElement(Chat),
    });
  }

  try {
    await render(createElement(Dock, { detached: false }));
    const docked = writers.at(-1);
    expect(docked).toBeDefined();
    expect(main.document.body.textContent).toContain(request.body);
    expect(main.document.body.textContent).not.toContain("Editor stage");

    await render(createElement(Dock, { detached: true }));
    expect(main.document.body.textContent).toContain("Editor stage");
    expect(main.document.body.textContent).toContain("Editor chat");
    expect(main.document.body.textContent).not.toContain(request.body);
    expect(child.document.body.textContent).toContain(request.body);
    expect(writers.at(-1)).toBeUndefined();

    await render(createElement(Dock, { detached: false }));
    expect(main.document.body.textContent).not.toContain("Editor stage");
    expect(main.document.body.textContent).toContain(request.body);
    expect(child.document.body.textContent).toBe("");
    expect(writers.at(-1)).toBe(docked);
  } finally {
    await unmount();
  }
});

test("the canvas window outlives editor locks and reopens where it was; only the user closing it closes the canvas, and closing the canvas closes it", async () => {
  const { useItemCanvas } = await import("../web/src/components/editor/item-canvas.ts");
  const { useEditorSession } = await import("../web/src/lib/editor-session.ts");
  const { session, render, unmount } = await board();
  const seen: Array<ReturnType<typeof useItemCanvas>> = [];
  const clear = { editing: false, history: false, preview: false, merging: false };
  const latest = () => seen.at(-1)!;
  stored.set("cutfac.canvasWindow", "not bounds");

  function Probe({ editing }: { editing: boolean }) {
    seen.push(useItemCanvas(item, useEditorSession().getRun(), { ...clear, editing }));

    return null;
  }

  const show = (editing = false) => render(createElement(Probe, { editing }));

  try {
    await show();
    expect(latest().canvasPage).toBeDefined();
    expect(latest().mainPage).toBe(latest().canvasPage);

    await act(() => latest().detach.open());
    const first = main.popups[0]!;
    expect(main.opened).toEqual(["popup,width=1180,height=780"]);
    expect(latest().detach.detached).toBe(true);
    expect(latest().mainPage).toBeUndefined();

    await show(true);
    expect(first.closed).toBe(false);
    expect(latest().canvasPage).toBeDefined();

    await show();
    Object.assign(first, { screenX: 40, screenY: 60, outerWidth: 900, outerHeight: 700 });
    await act(() => latest().detach.dock());
    expect(first.closed).toBe(true);
    expect(session.get("storyPick")).toEqual({ id: "plan", index: 0, pinned: true });
    expect(latest().mainPage).toBeDefined();

    await act(() => latest().detach.open());
    const second = main.popups[1]!;
    expect(main.opened[1]).toBe("popup,width=900,height=700,left=40,top=60");

    await act(() => second.dispatchEvent(new Event("pagehide")));
    expect(session.get("storyPick")).toBeNull();
    expect(latest().detach.detached).toBe(false);
    expect(latest().mainPage).toBeUndefined();

    await act(() => session.set("storyPick", undefined));
    await act(() => latest().detach.open());
    const third = main.popups[2]!;
    await act(() => session.set("storyPick", null));
    expect(third.closed).toBe(true);
    expect(latest().detach.detached).toBe(false);

    await act(() => session.set("storyPick", undefined));
    await act(() => latest().detach.open());
    const fourth = main.popups[3]!;
    const pinned = session.get("storyPick");
    await act(() => main.dispatchEvent(new Event("pagehide")));
    expect(fourth.closed).toBe(true);
    expect(session.get("storyPick")).toBe(pinned);

    await act(() => latest().detach.dock());
    await act(() => latest().detach.open());
    const fifth = main.popups[4]!;
    await unmount();
    expect(fifth.closed).toBe(true);
    expect(session.get("storyPick")).toBe(pinned);
  } finally {
    await unmount();
  }
});

test("in a plain browser, the canvas window opens beside the board within the screen's available area", async () => {
  const { useItemCanvas } = await import("../web/src/components/editor/item-canvas.ts");
  const { useEditorSession } = await import("../web/src/lib/editor-session.ts");
  const { render, unmount } = await board();
  const clear = { editing: false, history: false, preview: false, merging: false };
  const opens: Array<() => void> = [];

  function Probe() {
    opens.push(useItemCanvas(item, useEditorSession().getRun(), clear).detach.open);

    return null;
  }

  Object.defineProperty(main, "screen", {
    value: { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1080 },
    configurable: true,
  });
  main.screenX = 200;
  main.screenY = 100;
  main.outerWidth = 1000;
  main.outerHeight = 700;

  try {
    await render(createElement(Probe));
    await act(() => opens.at(-1)!());
    expect(main.opened).toEqual(["popup,width=720,height=780,left=1200,top=100"]);
  } finally {
    Reflect.deleteProperty(main, "screen");
    main.screenX = 0;
    main.screenY = 0;
    main.outerWidth = 0;
    main.outerHeight = 0;
    await unmount();
  }
});
