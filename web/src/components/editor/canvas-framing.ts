import { useOptionsStore, useReactFlow, useViewportStore } from "@xyflow/react";
import { useEffect, useRef, useState } from "react";

import {
  BOTTOM_TOOLBAR_CLEARANCE,
  frameRowsWithCompanion,
  INITIAL_FIT_MIN_ZOOM,
  type CanvasViewport,
  type PaneSize,
} from "../../lib/canvas-viewport.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import type { StoryPick } from "../../lib/storyboard.ts";
import { newItemsToFrame, visibleRect, type SizedItem } from "./canvas-board.ts";
import {
  panToRows,
  takeHistoryViewport,
  TEMP_ROW_NODE_ID,
  type CanvasFlowNode,
} from "./canvas-nodes.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { usePlanning } from "./planning-context.ts";
import { overview } from "./story-viewport.ts";

const FIT_PADDING = 0.15;

const FIT_DURATION = 250;

const CANVAS_FIELD = "input, textarea, select, [contenteditable='true']";

// PlanningProvider remounts on a version switch. Carry the previous items only to that pick.
const previousItems = new WeakMap<StoryPick, ReadonlySet<string>>();

function frameItem(node: CanvasFlowNode): SizedItem | undefined {
  if (node.type !== "row" && node.type !== "free") return undefined;

  return {
    id: node.id,
    x: node.position.x,
    y: node.position.y,
    width: node.width ?? node.measured?.width ?? 0,
    height: node.height ?? node.measured?.height ?? 0,
  };
}

function showsRow(row: SizedItem, viewport: CanvasViewport, pane: PaneSize) {
  const left = row.x * viewport.zoom + viewport.x;
  const top = row.y * viewport.zoom + viewport.y;

  return (
    left >= -0.5 &&
    top >= -0.5 &&
    left + row.width * viewport.zoom <= pane.width + 0.5 &&
    top + row.height * viewport.zoom <= pane.height - BOTTOM_TOOLBAR_CLEARANCE + 0.5
  );
}

function frameAddedRows(
  added: readonly SizedItem[],
  active: SizedItem | undefined,
  pane: PaneSize,
  viewport: CanvasViewport,
): CanvasViewport {
  // panToRows pads both ends by `padding`; its bottom padding becomes the toolbar clearance.
  const panPane = {
    width: pane.width,
    height: pane.height - BOTTOM_TOOLBAR_CLEARANCE + overview.padding,
  };

  const panned = panToRows(added, panPane, viewport, overview.padding);

  const companion =
    active !== undefined && !added.some((row) => row.id === active.id) ? active : undefined;

  const framed = companion === undefined ? added : [companion, ...added];

  if (framed.every((row) => showsRow(row, panned, pane))) return panned;

  return frameRowsWithCompanion(
    companion === undefined ? [] : [companion],
    added,
    pane,
    Math.min(INITIAL_FIT_MIN_ZOOM, viewport.zoom),
    viewport.zoom,
  );
}

export function useFrameNewItems(nodes: readonly CanvasFlowNode[]) {
  const flow = useReactFlow<CanvasFlowNode>();
  const view = useCanvasWindow();
  const container = useOptionsStore((state) => state.domNode);
  const width = useViewportStore((state) => state.width);
  const height = useViewportStore((state) => state.height);
  const { recentRowId, page } = usePlanning()!;
  const session = useEditorSession();
  const [jump] = useSessionField("canvasJump");
  const [held, setHeld] = useState(false);
  const seen = useRef<ReadonlySet<string> | undefined>(undefined);
  const waiting = useRef<Set<string>>(new Set());

  useEffect(
    () => () => {
      const pick = session.get("storyPick");

      if (pick?.version && pick.version !== page.key && seen.current) {
        const previous = new Set(seen.current);
        previous.delete(TEMP_ROW_NODE_ID);
        previousItems.set(pick, previous);
      }
    },
    [page.key, session],
  );

  useEffect(() => {
    if (container === null) return;
    let down = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const inField = () => {
      const active = view.document.activeElement;

      return active !== null && container.contains(active) && active.matches(CANVAS_FIELD);
    };

    const sync = () => setHeld(down || inField());

    const onDown = (event: PointerEvent) => {
      const target = event.target;
      // SAFETY: a pointer event dispatched on this window targets a DOM node.
      const node = target as Node | null;

      if (node === null || !container.contains(node)) return;
      down = true;
      sync();
    };

    const onUp = () => {
      down = false;
      sync();
    };

    const onFocus = () => {
      clearTimeout(timer);
      timer = setTimeout(sync, 0);
    };

    view.addEventListener("pointerdown", onDown, true);
    view.addEventListener("pointerup", onUp, true);
    view.addEventListener("pointercancel", onUp, true);
    view.addEventListener("blur", onUp);
    view.addEventListener("focusin", onFocus, true);
    view.addEventListener("focusout", onFocus, true);
    sync();

    return () => {
      clearTimeout(timer);
      view.removeEventListener("pointerdown", onDown, true);
      view.removeEventListener("pointerup", onUp, true);
      view.removeEventListener("pointercancel", onUp, true);
      view.removeEventListener("blur", onUp);
      view.removeEventListener("focusin", onFocus, true);
      view.removeEventListener("focusout", onFocus, true);
    };
  }, [container, view]);

  useEffect(() => {
    if (width <= 0 || height <= 0 || !flow.viewportInitialized) return;

    const rows: SizedItem[] = [];
    const free: SizedItem[] = [];
    const present = new Set<string>();

    for (const node of nodes) {
      const item = frameItem(node);

      if (item === undefined) continue;
      present.add(item.id);

      if (node.type === "row") {
        if (recentRowId === undefined || node.data.row?.id !== recentRowId) rows.push(item);
      } else free.push(item);
    }

    const activeNode = nodes.find((node) => node.type === "row" && node.data.kind === "active");
    const activeItem = activeNode === undefined ? undefined : frameItem(activeNode);

    const pick = session.get("storyPick");
    const before = seen.current ?? (pick && previousItems.get(pick));

    if (pick) previousItems.delete(pick);

    seen.current = present;

    const duration = () =>
      view.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : FIT_DURATION;

    if (jump === page.key && !held) {
      const target = takeHistoryViewport(session, page.key, nodes, { width, height });

      if (target !== undefined) {
        waiting.current.clear();
        void flow.setViewport(target, { duration: duration() });

        return;
      }
    }

    if (!before) return;

    const viewport = flow.getViewport();
    const pane = { width, height };

    const visible = visibleRect(viewport, {
      width,
      height: height - BOTTOM_TOOLBAR_CLEARANCE,
    });

    waiting.current = new Set([...waiting.current].filter((id) => present.has(id)));

    for (const row of rows) {
      if (!before.has(row.id)) waiting.current.add(row.id);
    }

    for (const id of newItemsToFrame(before, free, visible)) waiting.current.add(id);

    if (held || waiting.current.size === 0) return;

    const pending = waiting.current;
    const added = rows.filter((row) => pending.has(row.id));
    const frame = newItemsToFrame(new Set(), free, visible).filter((id) => pending.has(id));

    waiting.current = new Set();

    if (added.length > 0) {
      const target = frameAddedRows(added, activeItem, pane, viewport);

      if (target.x !== viewport.x || target.y !== viewport.y || target.zoom !== viewport.zoom) {
        void flow.setViewport(target, { duration: duration() });

        return;
      }
    }

    if (frame.length === 0) return;

    void flow.fitView({
      nodes: frame.map((id) => ({ id })),
      padding: FIT_PADDING,
      maxZoom: flow.getViewport().zoom,
      duration: duration(),
    });
  }, [flow, held, height, jump, nodes, page.key, recentRowId, session, view, width]);
}
