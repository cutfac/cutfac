import { expect, test } from "bun:test";

import { createElement } from "react";

import { canvasLookup } from "../src/core/canvasLayout.ts";
import type { CanvasCommand } from "../web/src/lib/canvas-commands.ts";
import type { CanvasShortcut } from "../web/src/lib/canvas-shortcuts.ts";
import type { EditCommand } from "../web/src/lib/edit-commands.ts";
import {
  board,
  childWindow,
  installFakeWindow,
  main,
  type FakeDocument,
} from "./canvasWindowDom.ts";

installFakeWindow();

const item = (await import("./canvasWindowPlanning.ts")).itemWith([]);

/** A key pressed in `doc`, as the browser hands it to the page. */
function press(doc: FakeDocument, code: string, mods: { metaKey?: boolean } = {}) {
  const event = Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), {
    code,
    key: code.replace("Key", "").toLowerCase(),
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    repeat: false,
    isComposing: false,
    keyCode: 0,
    ...mods,
  });

  doc.dispatchEvent(event);
  doc.defaultView?.dispatchEvent(event);
}

/** The canvas's shortcuts and palette host, wired as the board wires them, portaled into `child`. */
async function canvasIn(child: ReturnType<typeof childWindow>) {
  const shortcuts = import("../web/src/components/editor/use-canvas-shortcuts.ts");
  const figures = import("../web/src/components/editor/figures/figure-commands.ts");
  const windows = import("../web/src/components/editor/canvas-window.tsx");
  const { useCanvasShortcuts } = await shortcuts;
  const { figureCommands } = await figures;
  const { CanvasHost, useCanvasWindow } = await windows;
  const { useCanvasPaletteHost } = await import("../web/src/lib/canvas-commands.ts");
  const ran: string[] = [];

  const command = (id: string): CanvasCommand => ({
    id,
    group: "make",
    label: id,
    run: () => ran.push(id),
  });

  const actions: Record<CanvasShortcut | EditCommand, CanvasCommand> = {
    rect: command("rect"),
    ellipse: command("ellipse"),
    text: command("text"),
    arrow: command("arrow"),
    line: command("line"),
    select: command("select"),
    pan: command("pan"),
    note: command("note"),
    lock: command("lock"),
    snapping: command("snapping"),
    stroke: command("stroke"),
    fill: command("fill"),
    editText: command("editText"),
    selectAll: command("selectAll"),
    delete: command("delete"),
    duplicate: command("duplicate"),
    help: command("help"),
    fit: command("fit"),
    fitSelection: command("fitSelection"),
    zoom100: command("zoom100"),
    zoomIn: command("zoomIn"),
    zoomOut: command("zoomOut"),
    undo: command("undo"),
    redo: command("redo"),
  };

  const edit = figureCommands({
    items: [],
    selection: { items: [], target: undefined },
    plan: undefined,
    locked: false,
    layoutLocked: false,
    lookup: canvasLookup([]),
    visible: () => ({ x: 0, y: 0, w: 500, h: 500 }),
    notify: () => {},
    select: () => {},
    commitCanvas: async () => true,
    updateShot: () => false,
  });

  const openLocal = () => ran.push("palette");

  function Canvas() {
    useCanvasPaletteHost(useCanvasWindow(), openLocal);
    useCanvasShortcuts(actions, edit, openLocal, () => {});

    return null;
  }

  const opened = await board(item);
  child.document.activeElement = child.document.body;
  const view: Pick<Window, "focus"> = child;
  const children = createElement(Canvas);
  // SAFETY: The canvas renders into the fake window's document.
  const host = { child: view as Window, children };
  // oxlint-disable-next-line react/no-children-prop -- createElement's types need a required `children` in the props.
  await opened.render(createElement(CanvasHost, host));

  return { ...opened, ran };
}

test("figure tools and their shortcuts answer in the canvas window, not in the editor's", async () => {
  const child = childWindow();
  const { ran, unmount } = await canvasIn(child);

  try {
    press(child.document, "KeyR");
    press(child.document, "KeyA");
    expect(ran).toEqual(["rect", "arrow"]);

    press(main.document, "KeyR");
    press(child.document, "KeyZ", { metaKey: true });
    press(child.document, "KeyK", { metaKey: true });
    expect(ran).toEqual(["rect", "arrow", "undo", "palette"]);
  } finally {
    await unmount();
  }
});

test("Undo from the desktop menu takes back a figure in the focused canvas window, and goes to the editor once it has the focus", async () => {
  const { installEditCommands, onEditCommand } = await import("../web/src/lib/edit-commands.ts");
  const child = childWindow();
  const menus: Array<(command: EditCommand) => void> = [];
  const video: EditCommand[] = [];

  const uninstall = installEditCommands({
    onEditCommand: (listener) => {
      menus.push(listener);

      return () => {};
    },
  });

  const stop = onEditCommand((command) => video.push(command));
  const { ran, unmount } = await canvasIn(child);

  try {
    child.document.focused = true;
    menus[0]!("undo");
    expect({ canvas: ran, video }).toEqual({ canvas: ["undo"], video: [] });

    child.document.focused = false;
    menus[0]!("redo");
    expect({ canvas: ran, video }).toEqual({ canvas: ["undo"], video: ["redo"] });
  } finally {
    stop();
    uninstall();
    await unmount();
  }
});
