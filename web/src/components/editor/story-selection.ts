import { useReactFlow, useViewportStore, type Node } from "@xyflow/react";
import { useEffect, useEffectEvent, useState, type PointerEvent } from "react";

import { MIN_BOX, boxBetween, type Box, type Point } from "../../lib/box.ts";
import { layersInRegion } from "../../lib/frame-layers.ts";
import type { StoryTarget } from "../../lib/storyboard.ts";
import { clampUnit } from "../../lib/target.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { useStoryInteraction } from "./story-interaction.tsx";

export function useStoryControls(fit?: { padding: number; maxZoom: number }) {
  const { state, dispatch } = useStoryInteraction();
  const view = useCanvasWindow();
  const flow = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);

  const resize = useEffectEvent(() => {
    if (fit === undefined) return;

    if (
      state.matches({ ready: "asking" }) ||
      state.matches({ ready: "editing" }) ||
      state.matches("submitting")
    )
      return;
    void flow.fitView(fit);
  });

  useEffect(() => {
    if (!fit || !width || !height) return;
    const raf = view.requestAnimationFrame(() => resize());

    return () => view.cancelAnimationFrame(raf);
  }, [fit, width, height, view]);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented)
        dispatch({ type: "cancel" });
    };

    view.addEventListener("keydown", escape);

    return () => view.removeEventListener("keydown", escape);
  }, [view, dispatch]);

  return { state, dispatch, width, height, panButtons: view === window ? [1, 2] : false };
}

interface Drag {
  pointer: number;
  from: Point;
  frame: HTMLElement | null;
  number: number;
}

function relative(point: Point, rect: DOMRect) {
  return {
    x: clampUnit((point.x - rect.left) / rect.width),
    y: clampUnit((point.y - rect.top) / rect.height),
  };
}

function marked(frame: HTMLElement, from: Point, to: Point) {
  const bounds = frame.getBoundingClientRect();
  const region = boxBetween(relative(from, bounds), relative(to, bounds));

  if (region.w < MIN_BOX || region.h < MIN_BOX) return {};

  const subjects = frame.querySelector("[data-style-frame]")
    ? layersInRegion(frame, region)
    : Array.from(frame.querySelectorAll("[data-subject]"))
        .filter((element) => {
          const rect = element.getBoundingClientRect();

          return (
            rect.right > Math.min(from.x, to.x) &&
            rect.left < Math.max(from.x, to.x) &&
            rect.bottom > Math.min(from.y, to.y) &&
            rect.top < Math.max(from.y, to.y)
          );
        })
        .map((element) => element.textContent)
        .join(" ");

  return { region, ...(subjects && { subjects }) };
}

export function useStorySelection(
  disabled: boolean,
  selection: StoryTarget | undefined,
  choose: (target: StoryTarget | undefined) => void,
  mark: () => void,
  marking: boolean,
  singleFrame = false,
) {
  const flow = useReactFlow<Node<{ number: number }>>();
  const [drag, setDrag] = useState<Drag>();
  const [outline, draw] = useState<Box>();

  function reset() {
    setDrag(undefined);
    draw(undefined);
  }

  function down(event: PointerEvent<HTMLDivElement>) {
    if (disabled || event.button !== 0 || !event.isPrimary) return;

    const view = event.currentTarget.ownerDocument.defaultView;

    if (!(event.target instanceof Element) && !(view && event.target instanceof view.Element))
      return;

    if (event.target.closest("[data-canvas-grip], [data-free]")) return;
    const frame = event.target.closest<HTMLElement>("[data-story-frame]");

    if (!frame && event.target.closest("input, textarea, button, a, [data-direct]")) return;
    // Suppress the compatibility mousedown. A different window's MouseEvent bypasses React Flow's button filter.
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    mark();

    const number = Number(
      event.target.closest<HTMLElement>("[data-story-shot]")?.dataset.storyShot,
    );

    setDrag({
      pointer: event.pointerId,
      from: { x: event.clientX, y: event.clientY },
      frame,
      number,
    });
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    if (!drag || !marking || event.pointerId !== drag.pointer) return;
    const rect = event.currentTarget.getBoundingClientRect();
    draw(
      boxBetween(relative(drag.from, rect), relative({ x: event.clientX, y: event.clientY }, rect)),
    );
  }

  function up(event: PointerEvent<HTMLDivElement>) {
    if (!drag || event.pointerId !== drag.pointer) return;
    reset();

    if (disabled || !marking) return;
    const to = { x: event.clientX, y: event.clientY };
    const click = Math.hypot(to.x - drag.from.x, to.y - drag.from.y) < 4;

    if (singleFrame && drag.frame && drag.number) {
      choose({ selected: [drag.number], ...(!click && marked(drag.frame, drag.from, to)) });

      return;
    }

    const from = flow.screenToFlowPosition(drag.from);
    const area = boxBetween(from, flow.screenToFlowPosition(to));

    const nodes = flow
      .getIntersectingNodes({
        x: area.x,
        y: area.y,
        width: Math.max(1, area.w),
        height: Math.max(1, area.h),
      })
      .filter((node) => node.type === "shot");

    const numbers =
      click && drag.number
        ? [drag.number]
        : nodes.map((node) => node.data.number).toSorted((a, b) => a - b);

    const [first, ...rest] = numbers;

    if (first === undefined) {
      choose(undefined);

      return;
    }

    if (event.shiftKey && selection) {
      const low = Math.min(first, selection.selected[0]);
      const high = Math.max(numbers.at(-1)!, selection.selected.at(-1)!);
      choose({ selected: [low, ...Array.from({ length: high - low }, (_, i) => i + low + 1)] });

      return;
    }

    choose({
      selected: [first, ...rest],
      ...(!click && drag.frame && !rest.length && marked(drag.frame, drag.from, to)),
    });
  }

  return {
    outline: marking ? outline : undefined,
    events: {
      onPointerDownCapture: down,
      onPointerMove: move,
      onPointerUp: up,
      onPointerCancel: () => {
        reset();
        choose(undefined);
      },
      onLostPointerCapture: reset,
    },
  };
}
