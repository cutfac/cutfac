import { afterAll, beforeAll, expect, test } from "bun:test";

import { Option } from "effect";

import { canvasLookup } from "../src/core/canvasLayout.ts";
import type { CanvasItem } from "../src/core/planningCanvas.ts";
import { readFigures } from "../web/src/components/editor/figures/figure-clipboard.ts";
import { figureCommands } from "../web/src/components/editor/figures/figure-commands.ts";
import { board } from "./canvasHistorySupport.ts";

const { window, document } = globalThis;

const { languages } = navigator;

beforeAll(async () => {
  await import("sonner");
  Object.assign(globalThis, { window: {}, document: { documentElement: {} } });
  Object.assign(navigator, { languages: ["en"] });
});

afterAll(() => {
  Object.assign(globalThis, { window, document });
  Object.assign(navigator, { languages });
});

const box: CanvasItem = { id: "box", kind: "rect", x: 0, y: 0, w: 80, h: 60, rev: 5 };

function commands(canvas: ReturnType<typeof board>) {
  const { items } = canvas.view();

  return figureCommands({
    items,
    selection: { items: ["box"], target: undefined },
    plan: undefined,
    locked: false,
    layoutLocked: false,
    lookup: canvasLookup(items),
    visible: () => ({ x: 0, y: 0, w: 500, h: 500 }),
    notify: () => {},
    select: () => {},
    commitCanvas: canvas.history.commit,
    updateShot: () => false,
  });
}

function clipboard(keeps: boolean, reads?: string) {
  let stored = "";

  return {
    setData: (_format: string, text: string) => {
      if (keeps) stored = text;
    },
    getData: () => reads ?? stored,
  };
}

test("a cut the clipboard read back as other figures leaves the figures on the board", async () => {
  const { transferFigures } = await import("../web/src/components/editor/use-canvas-shortcuts.ts");
  const canvas = board([box]);
  const other = { cutfac: "figures/1", space: "canvas", items: [{ ...box, id: "other" }] };

  transferFigures(clipboard(true, JSON.stringify(other)), true, commands(canvas));
  await canvas.transactions.wait();

  expect(canvas.item("box")).toMatchObject({ kind: "rect", x: 0, w: 80 });
});

test("a cut the clipboard didn't keep leaves the figures on the board", async () => {
  const { transferFigures } = await import("../web/src/components/editor/use-canvas-shortcuts.ts");
  const canvas = board([box]);

  transferFigures(clipboard(false), true, commands(canvas));
  await canvas.transactions.wait();

  expect(canvas.item("box")).toMatchObject({ kind: "rect", x: 0, w: 80 });
});

test("a cut the clipboard kept takes the figures off the board and reads back", async () => {
  const { transferFigures } = await import("../web/src/components/editor/use-canvas-shortcuts.ts");
  const canvas = board([box]);
  const data = clipboard(true);

  expect(transferFigures(data, true, commands(canvas))).toBeTrue();
  await canvas.transactions.wait();

  expect(canvas.item("box")).toBeUndefined();
  expect(Option.isSome(readFigures(data.getData()))).toBeTrue();
});
