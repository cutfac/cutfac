import { getNodesBounds, getViewportForBounds, useReactFlow, type Viewport } from "@xyflow/react";
import { useEffect, useRef } from "react";

import { useCanvasWindow } from "./canvas-window.tsx";
import { useStoryInteraction } from "./story-interaction.tsx";
import type { ShotNode } from "./story-shot.tsx";

export const overview = { padding: 24, maxZoom: 1.2 };

export function useStoryViewport(
  nodes: ShotNode[],
  width: number,
  height: number,
  attached: boolean,
) {
  const { state, dispatch } = useStoryInteraction();
  const { selection, index } = state.context;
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

  const selected =
    asking && selection ? nodes.filter((n) => selection.selected.includes(n.data.number)) : [];

  const focused = editing ? nodes[index] : undefined;
  const bounds = getNodesBounds(focused ? [focused] : selected);
  const { x, y, width: w, height: h } = bounds;
  const count = nodes.length;

  useEffect(() => {
    if (!width || !height) return;

    const tick = view.requestAnimationFrame(() => {
      if (w && h) {
        const rect = { x, y, width: w, height: h };
        const viewport = flow.getViewport();
        const room = (attached ? 208 : 178) + (selection?.styleFrames ? 36 : 0);
        const above = viewport.y + rect.y * viewport.zoom;
        const below = height - above - rect.height * viewport.zoom;
        const left = viewport.x + rect.x * viewport.zoom;
        const right = width - left - rect.width * viewport.zoom;
        const fits = Math.min(left, right, above, below) >= 0 && Math.max(above, below) >= room;

        if (asking && fits && (selected.length > 1 || viewport.zoom >= 0.65) && !previous.current)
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
      else void flow.fitView(overview);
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
    selected.length,
    idle,
    count,
    attached,
    selection?.styleFrames,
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
