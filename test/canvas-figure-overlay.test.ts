import { afterAll, beforeAll, expect, test } from "bun:test";

import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";

import { isFigure } from "../src/core/canvasFigure.ts";
import type { FigureGeom } from "../src/core/figureModel.ts";
import type { CanvasItem } from "../src/core/planningCanvas.ts";
import type { FigureGestureContext } from "../web/src/components/editor/figures/figure-contract.ts";
import type { Session } from "../web/src/components/editor/figures/figure-session.ts";
import { board } from "./canvasHistorySupport.ts";

const { window, document } = globalThis;

const { languages } = navigator;

const roots: Root[] = [];

beforeAll(async () => {
  await import("sonner");
  Object.assign(globalThis, {
    window: { HTMLIFrameElement: EventTarget, addEventListener() {} },
    document: { documentElement: {} },
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.assign(navigator, { languages: ["en"] });
});

afterAll(() => {
  // A mounted root stays subscribed to the module-level figure stores after the globals go.
  act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  Object.assign(globalThis, { window, document });
  Object.assign(navigator, { languages });
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
});

const box: CanvasItem = { id: "box", kind: "rect", x: 0, y: 0, w: 80, h: 60, rev: 5 };

async function figureLayer(canvas: ReturnType<typeof board>) {
  const { useSpaceFigures } =
    await import("../web/src/components/editor/figures/figure-space-view.tsx");

  const { CANVAS_SPACE } = await import("../web/src/components/editor/figures/figure-press.ts");
  const { canvasGeom } = await import("../web/src/components/editor/figures/figure-resolve.ts");
  const drawn = new Map<string, FigureGeom>();

  function Layer({ stored }: { readonly stored: readonly FigureGeom[] }) {
    const { items } = useSpaceFigures({
      space: CANVAS_SPACE,
      stored,
      targets: [],
      selected: [],
      interactive: true,
      scale: 1,
      frame: undefined,
    });

    useEffect(() => {
      drawn.clear();

      for (const element of items) drawn.set(element.props.geom.id, element.props.geom);
    });

    return null;
  }

  const container: Pick<Document, "nodeType" | "addEventListener"> = {
    nodeType: 9,
    addEventListener() {},
  };

  // SAFETY: The layer renders no DOM nodes; only React's root event setup needs a container.
  const root = createRoot(container as Document);
  roots.push(root);

  return (id: string) => {
    const stored = canvas.view().items.filter(isFigure).map(canvasGeom);

    act(() => root.render(createElement(Layer, { stored })));

    return drawn.get(id);
  };
}

/** Drags figure `box` on the board as drawn now, the way a Select-tool press and release do. */
async function dragger(canvas: ReturnType<typeof board>) {
  const { canvasSpace } = await import("../web/src/components/editor/figures/figure-press.ts");
  const { finishSession } = await import("../web/src/components/editor/figures/figure-session.ts");
  const { NO_MODIFIERS } = await import("../web/src/components/editor/figures/figure-input.ts");
  const { applyOutcome } = await import("../web/src/components/editor/figures/figure-apply.ts");
  const env = { snapping: false, measure: undefined, newId: () => "copy" };

  const flow = {
    getZoom: () => 1,
    screenToFlowPosition: (point: { x: number; y: number }) => point,
  };

  return (from: number, to: number) => {
    const items = canvas.view().items;

    const ctx: FigureGestureContext = {
      canvasFigures: items.filter(isFigure),
      canvasItems: items,
      targets: [],
      selected: ["box"],
      cutSelected: undefined,
      layoutLocked: false,
      cutAt: () => ({ kind: "outside" }),
      commitCanvas: canvas.history.commit,
      updateShot: () => false,
      select: () => {},
      notify: () => {},
    };

    const space = canvasSpace(ctx, flow);
    const origin = { x: from, y: 15 };

    const press: Session = {
      kind: "press",
      id: "box",
      wasSelected: true,
      toggle: false,
      moving: space.figures.filter((geom) => geom.id === "box"),
      items: [],
      copies: new Map(),
      origin,
      start: origin,
    };

    const sample = { client: { x: to, y: 15 }, mods: NO_MODIFIERS, time: 50 };

    applyOutcome(finishSession(press, sample, space, env), space, ctx, {
      requestAnimationFrame: () => 0,
    });
  };
}

test("an undo pressed while a drag is on its way shows in the drawn figures, and the next drag starts there", async () => {
  const canvas = board([box]);
  const drawn = await figureLayer(canvas);
  const drag = await dragger(canvas);
  const release = canvas.hold();

  drag(0, 40);
  expect(drawn("box")).toMatchObject({ x: 40 });
  const undone = canvas.history.undo();

  expect(drawn("box")).toMatchObject({ x: 0 });
  drag(0, 10);
  expect(drawn("box")).toMatchObject({ x: 10 });
  release();
  await undone;
  await canvas.transactions.wait();

  expect(canvas.item("box")).toMatchObject({ x: 10 });
  expect(drawn("box")).toMatchObject({ x: 10 });
});
