import { useOptionsStore, useReactFlow, useViewportStore } from "@xyflow/react";
import { useEffect, useRef, useState } from "react";

import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { newItemsToFrame, visibleRect, type SizedItem } from "./canvas-board.ts";
import { takeHistoryViewport, type CanvasFlowNode } from "./canvas-nodes.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { usePlanning } from "./planning-context.ts";

const FIT_PADDING = 0.15;

const FIT_DURATION = 250;

const CANVAS_FIELD = "input, textarea, select, [contenteditable='true']";

function frameItem(node: CanvasFlowNode): SizedItem | undefined {
  if (node.type === "row" && node.data.kind === "temp") return undefined;

  if (node.type !== "row" && node.type !== "free") return undefined;

  return {
    id: node.id,
    x: node.position.x,
    y: node.position.y,
    width: node.width ?? node.measured?.width ?? 0,
    height: node.height ?? node.measured?.height ?? 0,
  };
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
    const items: SizedItem[] = [];
    const skipped = new Set<string>();

    for (const node of nodes) {
      const item = frameItem(node);

      if (item === undefined) continue;
      items.push(item);

      if (node.type === "row" && node.data.row?.id === recentRowId) skipped.add(item.id);
    }

    const before = seen.current;
    const present = new Set(items.map((item) => item.id));

    seen.current = present;

    if (width <= 0 || height <= 0) return;

    const duration = () =>
      view.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : FIT_DURATION;

    if (jump === page.key && flow.viewportInitialized && !held) {
      const target = takeHistoryViewport(session, page.key, nodes, { width, height });

      if (target !== undefined) {
        waiting.current.clear();
        void flow.setViewport(target, { duration: duration() });

        return;
      }
    }

    if (before === undefined) return;

    const visible = visibleRect(flow.getViewport(), { width, height });
    const fresh = newItemsToFrame(before, items, visible).filter((id) => !skipped.has(id));

    waiting.current = new Set([...waiting.current].filter((id) => present.has(id)));

    for (const id of fresh) waiting.current.add(id);

    if (held || waiting.current.size === 0) return;

    const now = visibleRect(flow.getViewport(), { width, height });
    const outside = new Set(newItemsToFrame(new Set<string>(), items, now));
    const frame = [...waiting.current].filter((id) => outside.has(id));

    waiting.current = new Set();

    if (frame.length === 0) return;

    void flow.fitView({
      nodes: frame.map((id) => ({ id })),
      padding: FIT_PADDING,
      maxZoom: flow.getViewport().zoom,
      duration: duration(),
    });
  }, [flow, held, height, jump, nodes, page.key, recentRowId, session, view, width]);
}
