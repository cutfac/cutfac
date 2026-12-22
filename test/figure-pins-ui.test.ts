import { afterAll, expect, mock, spyOn, test } from "bun:test";

import { Option } from "effect";
import {
  act,
  createContext,
  createElement,
  Fragment,
  useContext,
  type ComponentProps,
  type ReactNode,
} from "react";

import type { CanvasFigure } from "../src/core/canvasFigure.ts";
import type { PlanningCanvas } from "../src/core/planningCanvas.ts";
import type { Concept, Shot, StoryboardEdit } from "../src/core/storyboard.ts";
import type { Feedback } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { canvasFigurePins, cutFigurePins, figurePinState } from "../web/src/lib/figure-pins.ts";
import type { Pin } from "../web/src/lib/requests.ts";
import { NO_RUN } from "../web/src/lib/run.ts";
import { itemWith, live, request, saved } from "./boardRequests.ts";
import { board, FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";

installFakeWindow();

const originalPopover = { ...(await import("@base-ui/react/popover")) };

interface MockOpenState {
  readonly open: boolean;
  readonly onOpenChange: ((open: boolean) => void) | undefined;
}

const MockOpen = createContext<MockOpenState | undefined>(undefined);

function MockRoot({
  children,
  open = false,
  onOpenChange,
}: {
  children?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return createElement(MockOpen.Provider, { value: { open, onOpenChange } }, children);
}

function MockTrigger({ children, ...props }: ComponentProps<"button">) {
  const state = useContext(MockOpen);

  return createElement(
    "button",
    {
      ...props,
      type: "button",
      onClick: () => {
        state?.onOpenChange?.(!state.open);
      },
    },
    children,
  );
}

function MockPortal({ children }: { children?: ReactNode }) {
  const state = useContext(MockOpen);

  return state?.open ? createElement(Fragment, null, children) : null;
}

function MockPositioner({ children }: { children?: ReactNode }) {
  return createElement(Fragment, null, children);
}

function MockPopup({ children, ...props }: ComponentProps<"div">) {
  return createElement("div", props, children);
}

mock.module("@base-ui/react/popover", () => ({
  Popover: {
    Root: MockRoot,
    Trigger: MockTrigger,
    Portal: MockPortal,
    Positioner: MockPositioner,
    Popup: MockPopup,
  },
}));

afterAll(() => {
  mock.module("@base-ui/react/popover", () => originalPopover);
});

const rect = (id: string): CanvasFigure => ({ id, kind: "rect", x: 10, y: 20, w: 80, h: 60 });

const onCanvas = (
  selected: readonly string[],
  extra: Partial<Feedback> = {},
): Partial<Feedback> => ({ canvas: { selected: [...selected], revision: 1 }, ...extra });

const onBox = (extra: Partial<Feedback> = {}) => onCanvas(["box"], extra);

const oval = (id: string): CanvasFigure => ({
  id,
  kind: "ellipse",
  x: 100,
  y: 30,
  w: 60,
  h: 40,
});

const canvasOf = (): PlanningCanvas => ({
  items: [
    rect("box"),
    oval("oval"),
    { id: "note", kind: "note", x: 300, y: 0, text: "Notes" },
    { id: "row", kind: "row", x: 600, y: 0, version: "v1" },
  ],
});

const storyboard = (
  plan: Concept,
  selected: StoryboardEdit["selected"],
  figures: NonNullable<StoryboardEdit["figures"]>,
  shotIds?: readonly string[],
): StoryboardEdit => ({
  plan,
  selected,
  figures,
  ...(shotIds !== undefined && { shotIds }),
});

test("canvas figure pins number canvas requests in chat order and drop figures no longer on the canvas", () => {
  const canvas = canvasOf();

  const entries: Feedback[] = [
    request("review", 5, onBox({ run: saved("done") })),
    request("comment", 3),
    request("halted", 6, onBox({ run: saved("failed") })),
    request("working", 2, onBox({ run: saved("running") })),
    request("decided", 7, onBox({ run: saved("done"), decision: "approved" })),
    request("waiting", 4, onCanvas(["box", "note", "gone"], { waiting: "claude" })),
    request("done", 1, onCanvas(["box", "row"], { run: saved("done"), status: "resolved" })),
    request("unsent", 8, onBox()),
    request("shape", 9, onCanvas(["oval"], { waiting: "claude" })),
  ];

  const item = itemWith(entries);
  const run = live("working", "running");
  expect(
    canvasFigurePins(item, canvas, run).map(({ figureId, pins }) => [
      figureId,
      pins.map(({ feedback, number, state }) => [feedback.id, number, state]),
    ]),
  ).toEqual([
    [
      "box",
      [
        ["working", 2, "working"],
        ["waiting", 4, "waiting"],
        ["review", 5, "review"],
        ["halted", 6, "halted"],
        ["unsent", 8, "waiting"],
      ],
    ],
    ["oval", [["shape", 9, "waiting"]]],
  ]);
  expect(
    canvasFigurePins(item, canvas, run, new Set(["box"])).map(({ figureId }) => figureId),
  ).toEqual(["oval"]);
  expect(canvasFigurePins(item, canvas, run, new Set(["box", "oval"]))).toEqual([]);
});

test("a figure request is waiting before its run starts and ready to review once it finishes", () => {
  const waiting = request("a", 1, onBox());
  const done = request("b", 2, onBox({ run: saved("done") }));
  const resolved = request("c", 3, onBox({ run: saved("done"), status: "resolved" }));

  expect(figurePinState(itemWith([]), waiting, NO_RUN)).toEqual(Option.some("waiting"));
  expect(figurePinState(itemWith([]), done, NO_RUN)).toEqual(Option.some("review"));
  expect(figurePinState(itemWith([]), resolved, NO_RUN)).toEqual(Option.none());
});

test("cut figure pins match a cut by shot id or number and keep only figures the cut still holds", () => {
  const shot: Shot = {
    id: "cut-a",
    seconds: 2,
    sketch: "",
    visual: "Door",
    line: "",
    purpose: "Open",
    figures: [
      { kind: "rect", id: "box", x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
      { kind: "ellipse", id: "oval", x: 0.5, y: 0.1, w: 0.2, h: 0.2 },
      { kind: "text", id: "label", x: 0.6, y: 0.7, text: "here" },
    ],
  };

  const other: Shot = {
    id: "other",
    seconds: 2,
    sketch: "",
    visual: "Other",
    line: "",
    purpose: "Other",
  };

  const single: Concept = { title: "Door", why: "Open", shots: [shot] };
  const pair: Concept = { title: "Door", why: "Open", shots: [other, shot] };

  const entries: Feedback[] = [
    request("byNumber", 1, { storyboard: storyboard(single, [1], ["box", "missing"]) }),
    request("resolved", 2, { status: "resolved", storyboard: storyboard(single, [1], ["box"]) }),
    request("byId", 3, { storyboard: storyboard(pair, [2], ["box", "oval"], ["cut-a"]) }),
    request("otherShot", 4, { storyboard: storyboard(pair, [1], ["box"], ["other"]) }),
    request("outside", 5, { storyboard: storyboard(pair, [2], ["box"]) }),
    request("decided", 6, {
      decision: "approved",
      storyboard: storyboard(single, [1], ["box"]),
    }),
    request("waiting", 7, { waiting: "claude", storyboard: storyboard(single, [1], ["oval"]) }),
    request("done", 8, { run: saved("done"), storyboard: storyboard(single, [1], ["label"]) }),
    request("missingOnly", 9, { storyboard: storyboard(single, [1], ["gone"]) }),
    request("halting", 10, {
      run: saved("stopped"),
      storyboard: storyboard(single, [1], ["label"]),
    }),
    request("cutWork", 11, {
      run: saved("running"),
      storyboard: storyboard(single, [1], ["box"]),
    }),
  ];

  const item = itemWith(entries);
  const run = live("cutWork", "running");
  expect(
    cutFigurePins(item, shot, 1, run).map(({ figureId, pins }) => [
      figureId,
      pins.map(({ feedback, number, state }) => [feedback.id, number, state]),
    ]),
  ).toEqual([
    [
      "box",
      [
        ["byNumber", 1, "waiting"],
        ["byId", 3, "waiting"],
        ["cutWork", 11, "working"],
      ],
    ],
    [
      "oval",
      [
        ["byId", 3, "waiting"],
        ["waiting", 7, "waiting"],
      ],
    ],
    [
      "label",
      [
        ["done", 8, "review"],
        ["halting", 10, "halted"],
      ],
    ],
  ]);
  expect(
    cutFigurePins(item, shot, 1, run, new Set(["box", "label"])).map(({ figureId }) => figureId),
  ).toEqual(["oval"]);
});

function findElement(
  root: FakeElement,
  matches: (element: FakeElement) => boolean,
): FakeElement | undefined {
  if (matches(root)) return root;

  for (const child of root.children) {
    const found = findElement(child, matches);

    if (found !== undefined) return found;
  }

  return undefined;
}

function findBy(root: FakeElement, attribute: string, value: string): FakeElement | undefined {
  return findElement(root, (element) => element.getAttribute(attribute) === value);
}

function buttonByText(root: FakeElement, text: string): FakeElement | undefined {
  return findElement(
    root,
    (element) => element.localName === "button" && element.textContent === text,
  );
}

async function click(host: FakeElement, target: FakeElement) {
  await act(() => {
    const event = new Event("click", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "target", { value: target });
    host.dispatchEvent(event);
  });
}

test("a numbered pin opens its prompt in a selectable popover and jumps to the request in chat", async () => {
  const { FigurePinCluster } = await import("../web/src/components/editor/figure-pin-badge.tsx");
  const opened = await board(itemWith([]));
  const pick = { id: "cut", index: 0, version: "v1" } as const;
  const feedback = request("ask", 1, { body: "Warm the frame and slow the cut" });
  const pin: Pin = { feedback, number: 3, state: "review" };
  const title = en.pins.title(3, en.pins.state.review);
  act(() => {
    opened.session.set("storyPick", pick);
    opened.session.set("tab", "details");
  });
  await opened.render(createElement(FigurePinCluster, { pins: [pin] }));

  try {
    const host = main.document.body.children.at(-1)!;

    const trigger = findElement(
      host,
      (element) => element.localName === "button" && element.getAttribute("data-figure-ui") === "",
    );

    const badge = trigger?.children[0];
    const cluster = host.children[0];
    expect(trigger).toBeDefined();
    expect(trigger!.getAttribute("data-figure-pin")).toBe("ask");
    expect(trigger!.getAttribute("data-figure-pin-ui")).toBe("");
    expect(trigger!.getAttribute("data-figure-id")).toBeNull();
    expect(trigger!.getAttribute("title")).toBe(title);
    expect(trigger!.getAttribute("aria-label")).toBe(title);
    expect(cluster?.getAttribute("class")).toContain("select-none");
    expect(badge?.textContent).toBe("3");
    expect(badge?.getAttribute("data-state")).toBe("review");
    expect(findBy(host, "aria-label", en.canvasFigures.pinPromptLabel)).toBeUndefined();
    await click(host, trigger!);
    const prompt = findBy(host, "aria-label", en.canvasFigures.pinPromptLabel);
    expect(prompt).toBeDefined();
    expect(prompt!.getAttribute("class")).toContain("select-text");
    expect(prompt!.textContent).toBe(feedback.body);
    expect(parent(prompt!)?.getAttribute("data-figure-pin-ui")).toBe("");
    expect(host.textContent).toContain(en.pins.state.review);
    const view = buttonByText(host, en.canvasFigures.pinViewInChat);
    expect(view).toBeDefined();
    await click(host, view!);
    expect(opened.session.get("tab")).toBe("chat");
    expect(opened.session.get("chatFocus")).toEqual({ id: "ask", nonce: expect.any(Number) });
    expect(opened.session.get("storyPick")).toEqual(pick);
    expect(findBy(host, "aria-label", en.canvasFigures.pinPromptLabel)).toBeUndefined();
  } finally {
    await opened.unmount();
  }
});

const h = createElement;

// SAFETY: Only the width and height are read to tell whether the chat is laid out.
const measure = (width: number, height: number): DOMRect => ({ width, height }) as DOMRect;

const parent = (element: FakeElement): FakeElement | null =>
  element.parentNode instanceof FakeElement ? element.parentNode : null;

const hiddenIn = (element: Element | FakeElement): boolean =>
  (element.getAttribute("class") ?? "").split(/\s+/).includes("hidden") ||
  (element.parentNode instanceof FakeElement && hiddenIn(element.parentNode));

test("View in chat reveals a collapsed drawer and history, then scrolls once the request is measurable", async () => {
  const focus = await import("../web/src/components/editor/chat-focus.tsx");
  const { FigurePinCluster } = await import("../web/src/components/editor/figure-pin-badge.tsx");
  const { ItemDock } = await import("../web/src/components/editor/planning-dock.tsx");
  const { useStoryPage } = await import("../web/src/components/editor/creative-page.ts");
  const { useEditorSession, useSessionField } = await import("../web/src/lib/editor-session.ts");
  const scroller = await import("../web/src/components/ui/message-scroller.tsx");
  const proto = FakeElement.prototype;
  const boundingRect = proto.getBoundingClientRect;
  const calls: Array<{ id: string; visible: boolean }> = [];
  const targets = new Map<string, Element>();

  proto.getBoundingClientRect = function (this: FakeElement) {
    return hiddenIn(this) ? measure(0, 0) : measure(1200, 800);
  };

  const scrollSpy = spyOn(scroller, "useMessageScroller").mockReturnValue({
    scrollToMessage: (id) => (calls.push({ id, visible: !hiddenIn(targets.get(id)!) }), true),
    scrollToEnd: () => true,
    scrollToStart: () => true,
  });

  const feedback = request("ask", 1, { creative: { kind: "board" }, waiting: "claude" });
  const item = itemWith([feedback]);
  const pin: Pin = { feedback, number: 3, state: "review" };
  const opened = await board(item);

  function Dock() {
    const session = useEditorSession();
    const [history] = useSessionField("history");
    const [tab] = useSessionField("tab");
    const page = useStoryPage(item, session.getRun());

    const chat = h(
      "div",
      {
        className: history || tab !== "chat" ? "hidden" : "flex min-h-0 flex-1 flex-col",
        ref: (node: Element | null) => focus.chatTarget(targets, "ask", node),
      },
      h(focus.FocusChatRequest, { targets }),
    );

    return h(
      Fragment,
      null,
      h(FigurePinCluster, { pins: [pin] }),
      h(ItemDock, {
        child: undefined,
        canvas: page && {
          page,
          item,
          onRun: session.setRun,
          agent: "claude",
          settings: {},
          busy: false,
        },
        detached: false,
        attention: false,
        stage: h("p", null, "Editor stage"),
        strips: {},
        chat,
      }),
    );
  }

  try {
    act(() => opened.session.set("history", true));
    await opened.render(h(Dock));
    const host = main.document.body.children.at(-1)!;
    const section = () => findBy(host, "id", "planning-chat")!;
    expect(hiddenIn(section())).toBe(true);
    await click(host, findBy(host, "data-figure-pin", "ask")!);
    const view = buttonByText(host, en.canvasFigures.pinViewInChat);
    expect(view).toBeDefined();
    await click(host, view!);
    expect(hiddenIn(section())).toBe(false);
    expect(opened.session.get("history")).toBe(false);
    expect(opened.session.get("chatFocus")).toBeUndefined();
    expect(calls).toEqual([{ id: "ask", visible: true }]);
  } finally {
    scrollSpy.mockRestore();
    proto.getBoundingClientRect = boundingRect;
    await opened.unmount();
  }
});

test("dragging to select text inside an open pin popup never claims a figure gesture", async () => {
  const { FigurePinCluster } = await import("../web/src/components/editor/figure-pin-badge.tsx");

  const { gestureBlocked } = await import("../web/src/components/editor/figures/figure-press.ts");

  const { figureTools } = await import("../web/src/components/editor/figures/figure-tools.ts");
  const opened = await board(itemWith([]));
  const feedback = request("ask", 1, { body: "Warm the frame and slow the cut" });
  const pin: Pin = { feedback, number: 3, state: "review" };

  try {
    await opened.render(h(FigurePinCluster, { pins: [pin] }));
    const host = main.document.body.children.at(-1)!;
    const trigger = findBy(host, "data-figure-pin", "ask")!;
    expect(trigger.getAttribute("data-figure-pin-ui")).toBe("");
    await click(host, trigger);
    const prompt = findBy(host, "aria-label", en.canvasFigures.pinPromptLabel)!;
    expect(parent(prompt)?.getAttribute("data-figure-pin-ui")).toBe("");
    expect(prompt.getAttribute("class")).toContain("select-text");
    expect(prompt.getAttribute("class")).not.toContain("cursor-pointer");
    let selector = "";
    prompt.closest = (value: string) => ((selector = value), parent(prompt));
    figureTools.set({ tool: "rect" });
    expect(gestureBlocked(prompt)).toBe(true);
    expect(selector).toContain("[data-figure-pin-ui]");
  } finally {
    figureTools.reset();
    await opened.unmount();
  }
});
