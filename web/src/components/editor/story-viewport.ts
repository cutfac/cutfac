import {
  getViewportForBounds,
  useReactFlow,
  useViewportStore,
  type FitViewOptions,
  type Rect,
  type Viewport,
} from "@xyflow/react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";

import {
  BOTTOM_TOOLBAR_CLEARANCE,
  frameRow,
  frameRowsWithCompanion,
  INITIAL_FIT_MIN_ZOOM,
  READABLE_ZOOM,
  viewportIn,
  viewportScopeKey,
  viewportsKey,
  withViewport,
  type CanvasOpening,
  type CanvasViewport,
  type PaneSize,
  type ViewportScope,
} from "../../lib/canvas-viewport.ts";
import { readSession, writeSession } from "../../lib/storage.ts";
import { canvasBounds, type CanvasBox } from "./canvas-board.ts";
import { rowBoxOf, TEMP_ROW_NODE_ID, type CanvasFlowNode } from "./canvas-nodes.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { useStoryInteraction } from "./story-interaction.tsx";
import type { ShotNode } from "./story-shot.tsx";
import { viewportSelection } from "./viewport-selection.ts";

export const overview = { padding: 24, maxZoom: 1.2 };

const framePad = { x: overview.padding, top: overview.padding, bottom: BOTTOM_TOOLBAR_CLEARANCE };

export function overviewViewport(
  bounds: Rect,
  width: number,
  height: number,
  padding: FitViewOptions["padding"] = overview.padding,
) {
  return getViewportForBounds(bounds, width, height, 0.12, overview.maxZoom, padding);
}

export const openingOverview = (all: Rect, width: number, height: number) =>
  overviewViewport(all, width, height, framePad);

export function openingViewport({
  opening,
  pane,
  all,
  nodes,
  focus,
  companion,
}: {
  readonly opening: CanvasOpening;
  readonly pane: PaneSize | undefined;
  readonly all: Rect;
  readonly nodes: readonly CanvasFlowNode[];
  readonly focus: string | undefined;
  readonly companion: string | undefined;
}): CanvasViewport | undefined {
  if (opening.kind === "remembered") return opening.viewport;

  if (pane === undefined) return undefined;

  const rowBox = opening.kind === "row" ? rowBoxOf(nodes, opening.node) : undefined;

  if (rowBox === undefined) return openingOverview(all, pane.width, pane.height);

  const companionBox =
    opening.kind === "row" && opening.node === focus && companion !== undefined
      ? rowBoxOf(nodes, companion)
      : undefined;

  if (companionBox !== undefined)
    return frameRowsWithCompanion([companionBox], [rowBox], pane, INITIAL_FIT_MIN_ZOOM);

  const historyJump = opening.kind === "row" && opening.node === TEMP_ROW_NODE_ID;

  return frameRow(rowBox, pane, historyJump ? READABLE_ZOOM : INITIAL_FIT_MIN_ZOOM);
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

export const trackViewport = (scope: ViewportScope, viewport: Viewport) => {
  viewports.set(viewportScopeKey(scope), viewport);
};

export function useSyncRememberedViewport(scope: ViewportScope, initial: Viewport | undefined) {
  const { viewportInitialized } = useReactFlow();
  const [x, y, zoom] = useViewportStore((state) => state.transform);
  const last = useRef<Viewport | undefined>(undefined);
  const saved = useRef<string | undefined>(undefined);
  const ready = initial !== undefined && viewportInitialized;
  const { root, itemId, created } = scope;

  useLayoutEffect(() => {
    if (initial === undefined) return;
    const owner = { root, itemId, created };
    const key = viewportScopeKey(owner);

    if (saved.current === key) return;
    saved.current = key;
    rememberViewport(owner, initial);
    last.current = initial;
  }, [root, itemId, created, initial]);

  useLayoutEffect(() => {
    if (!ready || !(zoom > 0)) return;
    const viewport = { x, y, zoom };

    trackViewport({ root, itemId, created }, viewport);
    last.current = viewport;
  }, [root, itemId, created, ready, x, y, zoom]);

  useLayoutEffect(
    () => () => {
      const viewport = last.current;

      if (viewport !== undefined && viewport.zoom > 0)
        rememberViewport({ root, itemId, created }, viewport);
    },
    [root, itemId, created],
  );
}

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

export type ViewportFramingMode = "preserve" | "jump" | "stay";

export type StoryViewportDecision =
  | { readonly kind: "keep" }
  | { readonly kind: "frame"; readonly viewport: Viewport };

export function storyViewportAction(input: {
  readonly mode: "editing" | "asking";
  readonly rect: Rect;
  readonly viewport: Viewport;
  readonly pane: { readonly width: number; readonly height: number };
  readonly room: number;
  readonly framing: ViewportFramingMode;
  readonly pickedCount: number;
  readonly hasPrevious: boolean;
}): StoryViewportDecision {
  const { mode, rect, viewport, pane, room, framing, pickedCount, hasPrevious } = input;

  if (mode === "editing")
    return {
      kind: "frame",
      viewport: getViewportForBounds(rect, pane.width, pane.height, 0.12, 1.45, 30),
    };

  if (framing !== "jump") return { kind: "keep" };

  const above = viewport.y + rect.y * viewport.zoom;
  const below = pane.height - above - rect.height * viewport.zoom;
  const left = viewport.x + rect.x * viewport.zoom;
  const right = pane.width - left - rect.width * viewport.zoom;
  const visible = Math.min(left, right, above, below) >= 0;
  const fits = visible && Math.max(above, below) >= room;

  if (fits && (pickedCount > 1 || viewport.zoom >= 0.65) && !hasPrevious) return { kind: "keep" };

  const xPad = Math.min(18, Math.floor(pane.width * 0.1));
  const topPad = Math.min(16, Math.floor(pane.height * 0.1));
  const bottomPad = Math.min(room, Math.max(0, Math.floor(pane.height * 0.55) - topPad));

  return {
    kind: "frame",
    viewport: getViewportForBounds(rect, pane.width, pane.height, 0.12, 1.25, {
      x: xPad,
      top: topPad,
      bottom: bottomPad,
    }),
  };
}

export function useStoryViewport(
  shots: ShotNode[],
  canvasNodeIds: readonly string[],
  boxes: readonly CanvasBox[],
  all: Rect,
  width: number,
  height: number,
  attached: boolean,
) {
  const { state, dispatch, navigation, consumeNavigation } = useStoryInteraction();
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

  const nav = asking && selection && navigation?.selection === selection ? navigation : undefined;

  const framing: ViewportFramingMode =
    nav?.kind === "preserve" ? "preserve" : nav?.kind === "jump" && !nav.framed ? "jump" : "stay";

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
  const skipDrawing = drawing && framing !== "jump";
  const fit = flow.getNodesBounds(focused ? [focused.id] : skipDrawing ? [] : [...picked.cuts]);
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

    if (skipDrawing) {
      previous.current = null;

      return;
    }

    const tick = view.requestAnimationFrame(() => {
      if (w && h) {
        const rect = { x, y, width: w, height: h };
        const viewport = flow.getViewport();
        const room = (attached ? 208 : 178) + (selection?.styleFrames ? 36 : 0);

        const decision = storyViewportAction({
          mode: editing ? "editing" : "asking",
          rect,
          viewport,
          pane: { width, height },
          room,
          framing,
          pickedCount: picked.cuts.length,
          hasPrevious: previous.current !== null,
        });

        if (framing === "jump" && nav?.id !== undefined && nav.kind === "jump" && !nav.framed)
          consumeNavigation?.(nav.id, "framed");

        if (decision.kind === "keep") return;

        previous.current ??= { viewport, width, height, count };
        void flow.setViewport(decision.viewport);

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
    nav?.id,
    nav?.kind,
    nav?.framed,
    consumeNavigation,
    framing,
    picked.cuts.length,
    idle,
    count,
    attached,
    selection,
    skipDrawing,
    editing,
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
