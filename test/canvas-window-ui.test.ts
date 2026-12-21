import { expect, test } from "bun:test";

import { act, createElement } from "react";

import type { Feedback, ItemDetail } from "../web/src/api.ts";
import {
  board as openBoard,
  main,
  stored,
  installFakeWindow,
  childWindow,
} from "./canvasWindowDom.ts";
import { episode } from "./editorTabsSupport.ts";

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
        onItem: () => {},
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
    seen.push(useItemCanvas(item, useEditorSession().getRun(), { ...clear, editing }, () => {}));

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
