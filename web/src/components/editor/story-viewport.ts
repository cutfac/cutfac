import {
  getViewportForBounds,
  useReactFlow,
  type FitViewOptions,
  type Rect,
  type Viewport,
} from "@xyflow/react";
import { useEffect, useEffectEvent, useRef } from "react";

import {
  viewportIn,
  viewportScopeKey,
  viewportsKey,
  withViewport,
  type CanvasViewport,
  type ViewportScope,
} from "../../lib/canvas-viewport.ts";
import { readSession, writeSession } from "../../lib/storage.ts";
import { canvasBounds, type CanvasBox } from "./canvas-board.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { useStoryInteraction } from "./story-interaction.tsx";
import type { ShotNode } from "./story-shot.tsx";
import { viewportSelection } from "./viewport-selection.ts";

export const overview = { padding: 24, maxZoom: 1.2 };

export function overviewViewport(
  bounds: Rect,
  width: number,
  height: number,
  padding: FitViewOptions["padding"] = overview.padding,
) {
  return getViewportForBounds(bounds, width, height, 0.12, overview.maxZoom, padding);
}

const viewports = new Map<string, Viewport>();

export const savedViewport = (scope: ViewportScope): CanvasViewport | undefined => {
  const key = viewportScopeKey(scope);
  const remembered = viewports.get(key);

  if (remembered !== undefined) return remembered;

  const stored = viewportIn(readSession(viewportsKey(scope.root)), scope);

  if (stored !== undefined) viewports.set(key, stored);

  return stored;
};

export const rememberViewport = (scope: ViewportScope, viewport: Viewport) => {
  viewports.set(viewportScopeKey(scope), viewport);

  const key = viewportsKey(scope.root);

  writeSession(key, withViewport(readSession(key), scope, viewport));
};

const focusRows = new Map<string, string>();

const companionRows = new Map<string, string>();

/** Ask the next canvas open of `itemId` to frame `node`, and optionally `companion`, once. */
export const focusRowOnOpen = (itemId: string, node: string, companion?: string) => {
  focusRows.set(itemId, node);

  if (companion === undefined) companionRows.delete(itemId);
  else companionRows.set(itemId, companion);
};

export const focusedRow = (itemId: string) => focusRows.get(itemId);

export const focusedCompanion = (itemId: string) => companionRows.get(itemId);

export const clearFocusedRow = (itemId: string, node: string) => {
  if (focusRows.get(itemId) !== node) return;

  focusRows.delete(itemId);
  companionRows.delete(itemId);
};

export const forgetFocusedRow = (itemId: string) => {
  focusRows.delete(itemId);
  companionRows.delete(itemId);
};

export function useStoryViewport(
  shots: ShotNode[],
  canvasNodeIds: readonly string[],
  boxes: readonly CanvasBox[],
  all: Rect,
  width: number,
  height: number,
  attached: boolean,
) {
  const { state, dispatch, framedSelection } = useStoryInteraction();
  const { selection, items, index } = state.context;
  const playing = state.matches({ ready: "playing" });
  const editing = state.matches({ ready: "editing" });

  const asking =
    state.context.ends.length === 0 &&
    (state.matches({ ready: "asking" }) || state.matches("submitting"));

  const idle = state.matches({ ready: "idle" }) || state.matches({ ready: "lost" });
  const view = useCanvasWindow();
  const flow = useReactFlow<ShotNode>();

  const previous = useRef<{
    viewport: Viewport;
    width: number;
    height: number;
    count: number;
  } | null>(null);

  const picked = asking
    ? viewportSelection(
        shots.map((shot) => ({ id: shot.id, number: shot.data.number })),
        selection,
        items,
        canvasNodeIds,
      )
    : { cuts: [], anchor: [] };

  const focused = editing ? shots[index] : undefined;
  const selectedIds = new Set(items);
  const figures = asking ? boxes.filter((box) => "figure" in box && selectedIds.has(box.id)) : [];
  const drawing = asking && (!!selection?.figures || figures.length > 0);
  const fit = flow.getNodesBounds(focused ? [focused.id] : drawing ? [] : [...picked.cuts]);
  const anchor = flow.getNodesBounds(focused ? [focused.id] : [...picked.anchor]);

  const bounds = figures.length ? canvasBounds(figures, anchor) : anchor;

  const { x, y, width: w, height: h } = fit;
  const count = shots.length;
  const nodeIds = shots.map((node) => node.id).join("\u0000");

  const fitAll = useEffectEvent(() => {
    void flow.setViewport(overviewViewport(all, width, height));
  });

  useEffect(() => {
    if (!width || !height) return;

    if (drawing) {
      previous.current = null;

      return;
    }

    const tick = view.requestAnimationFrame(() => {
      if (w && h) {
        const rect = { x, y, width: w, height: h };
        const viewport = flow.getViewport();
        const room = (attached ? 208 : 178) + (selection?.styleFrames ? 36 : 0);
        const above = viewport.y + rect.y * viewport.zoom;
        const below = height - above - rect.height * viewport.zoom;
        const left = viewport.x + rect.x * viewport.zoom;
        const right = width - left - rect.width * viewport.zoom;
        const visible = Math.min(left, right, above, below) >= 0;

        if (asking && selection && framedSelection?.current === selection && visible) return;

        const fits = visible && Math.max(above, below) >= room;

        if (
          asking &&
          fits &&
          (picked.cuts.length > 1 || viewport.zoom >= 0.65) &&
          !previous.current
        )
          return;

        previous.current ??= { viewport, width, height, count };

        const area = getViewportForBounds(
          rect,
          width,
          height,
          0.12,
          asking ? 1.25 : 1.45,
          asking ? { x: 18, top: 16, bottom: room } : 30,
        );

        void flow.setViewport(area);

        return;
      }

      if (!idle || !previous.current) return;
      const before = previous.current;
      previous.current = null;

      if (width === before.width && height === before.height && count === before.count)
        void flow.setViewport(before.viewport);
      else if (nodeIds) {
        const nodes = nodeIds.split("\u0000").map((id) => ({ id }));

        void flow.fitView({ ...overview, nodes });
      } else fitAll();
    });

    return () => view.cancelAnimationFrame(tick);
  }, [
    width,
    height,
    view,
    flow,
    x,
    y,
    w,
    h,
    asking,
    framedSelection,
    picked.cuts.length,
    idle,
    count,
    attached,
    selection,
    drawing,
    nodeIds,
  ]);

  useEffect(() => {
    if (!playing) return;

    const stop = () => {
      if (view.document.hidden) dispatch({ type: "cancel" });
    };

    view.document.addEventListener("visibilitychange", stop);

    return () => view.document.removeEventListener("visibilitychange", stop);
  }, [view, playing, dispatch]);

  return bounds;
}
