import { useReactFlow, useViewportStore, type Node } from "@xyflow/react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";

import type { PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import { MIN_BOX, boxBetween, type Box, type Point } from "../../lib/box.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { layersInRegion } from "../../lib/frame-layers.ts";
import type { StorySelection, StorySend } from "../../lib/story-machine.ts";
import type { Concept, StoryTarget } from "../../lib/storyboard.ts";
import { clampUnit } from "../../lib/target.ts";
import { marqueeSelection, type ActiveRowSelection, type CanvasBox } from "./canvas-board.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import type {
  CutSpaceHit,
  FigureGestureContext,
  FigureGestures,
} from "./figures/figure-contract.ts";
import {
  cutFrame,
  figureSelection,
  selectedCutFigures,
  selectionTarget,
} from "./figures/figure-targets.ts";
import { figureTools } from "./figures/figure-tools.ts";
import type { mixControls } from "./mix-row.ts";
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
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented
      )
        return;
      const { tool, gesture, editing } = figureTools.get();

      if (!tool && !gesture && !editing) dispatch({ type: "cancel" });
    };

    view.addEventListener("keydown", escape);

    return () => view.removeEventListener("keydown", escape);
  }, [view, dispatch]);

  return { state, dispatch, width, height, panButtons: view === window ? [1, 2] : false };
}

export function cutAt(
  view: Window,
  plan: Concept,
  locked: boolean,
  reason: string,
  point: Point,
): CutSpaceHit {
  for (const hit of view.document.elementsFromPoint(point.x, point.y)) {
    if (hit.closest("[data-figure-ui]")) continue;

    // Empty parts of the overlay pass through to its sibling frame for region marking.
    const element =
      hit.closest<HTMLElement>("[data-cut-figures]") ??
      hit
        .closest("[data-story-frame]")
        ?.parentElement?.querySelector<HTMLElement>("[data-cut-figures]");

    if (element) {
      const number = Number(element.closest<HTMLElement>("[data-story-shot]")?.dataset.storyShot);
      const shot = plan.shots[number - 1];

      if (locked || !shot?.id) return { kind: "locked", reason };

      return {
        kind: "editable",
        ref: {
          shotId: shot.id,
          number,
          element,
          frame: cutFrame(shot),
          figures: shot.figures ?? [],
        },
      };
    }

    if (hit.closest("[data-cut-picture]")) return { kind: "locked", reason };

    if (hit.closest("[data-free], [data-story-shot]")) break;
  }

  return { kind: "outside" };
}

export function useBoardSelection(
  pageKey: string,
  plan: Concept,
  canvas: PlanningCanvas,
  current: StorySelection,
  dispatch: StorySend,
) {
  const session = useEditorSession();

  function choosePick(pick: StorySelection | undefined) {
    if (!pick || (!pick.target && !pick.items.length)) {
      dispatch({ type: "cancel" });

      return;
    }

    dispatch({ type: "select", target: selectionTarget(plan, pick, canvas), items: pick.items });
  }

  const select: FigureGestureContext["select"] = (ids, mode, space) => {
    const latest = session.get("storyDrafts").get(pageKey) ?? plan;
    choosePick(figureSelection(latest, current, ids, mode, space));
  };

  return {
    cutSelected: selectedCutFigures(plan, current.target),
    select,
    choosePick,
    choose: (next: StoryTarget | undefined) => choosePick({ target: next, items: [] }),
    selectItem: (id: string, shift: boolean) =>
      select([id], shift ? "toggle" : "replace", { kind: "canvas" }),
  };
}

export function usePaneEvents(
  events: ReturnType<typeof useStorySelection>["events"],
  gestures: FigureGestures,
  pan: boolean,
) {
  const owner = useRef<number | undefined>(undefined);

  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (owner.current !== event.pointerId) return false;
    owner.current = undefined;
    gestures.cancel();

    return true;
  }

  return {
    onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
      if (pan || owner.current !== undefined) return;

      if (gestures.claim(event)) owner.current = event.pointerId;
      else events.onPointerDownCapture(event);
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      if (owner.current === event.pointerId) gestures.move(event);
      else events.onPointerMove(event);
    },
    onPointerUp(event: PointerEvent<HTMLDivElement>) {
      if (owner.current !== event.pointerId) return events.onPointerUp(event);
      owner.current = undefined;
      gestures.up(event);
    },
    onPointerCancel(event: PointerEvent<HTMLDivElement>) {
      if (!cancel(event)) events.onPointerCancel();
    },
    onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
      if (!cancel(event)) events.onLostPointerCapture();
    },
    onDoubleClickCapture(event: MouseEvent<HTMLDivElement>) {
      if (!pan && gestures.doubleClick(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
  };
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

export interface CanvasSelectionOptions {
  readonly mix?: ReturnType<typeof mixControls> | undefined;
  readonly boxes: readonly CanvasBox[];
  readonly active: ActiveRowSelection | undefined;
  readonly selected: readonly string[];
  readonly choose: (selection: StorySelection | undefined) => void;
}

export function useSelectedCanvas() {
  const interaction = useStoryInteraction();

  if (!interaction) return undefined;
  const { state, dispatch } = interaction;
  const { selection, items, cuts, text } = state.context;
  const active = state.matches({ ready: "asking" }) || state.matches("submitting");

  if (!active || (!selection && items.length === 0 && cuts.length === 0)) return undefined;

  return { selection, items, cuts, text, dispatch, pending: state.matches("submitting") };
}

export function useStorySelection(
  disabled: boolean,
  selection: StoryTarget | undefined,
  choose: (target: StoryTarget | undefined) => void,
  mark: () => void,
  marking: boolean,
  singleFrame = false,
  canvas?: CanvasSelectionOptions,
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

    if (!view || !(event.target instanceof view.Element)) return;

    if (event.target.closest("[data-canvas-grip], [data-free], [data-figure-ui]")) return;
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
    const selectedBox = boxBetween(from, flow.screenToFlowPosition(to));

    const area = {
      x: selectedBox.x,
      y: selectedBox.y,
      width: Math.max(1, selectedBox.w),
      height: Math.max(1, selectedBox.h),
    };

    const nodes = flow.getIntersectingNodes(area).filter((node) => node.type === "shot");

    const numbers =
      click && drag.number
        ? [drag.number]
        : nodes.map((node) => node.data.number).toSorted((a, b) => a - b);

    if (!canvas) {
      const [first, ...rest] = numbers;

      if (first === undefined) {
        choose(undefined);

        return;
      }

      if (event.shiftKey && selection) {
        const low = Math.min(first, selection.selected[0]);
        const high = Math.max(numbers.at(-1)!, selection.selected.at(-1)!);

        choose({
          selected: [low, ...Array.from({ length: high - low }, (_, i) => i + low + 1)],
        });

        return;
      }

      choose({
        selected: [first, ...rest],
        ...(!click && drag.frame && !rest.length && marked(drag.frame, drag.from, to)),
      });

      return;
    }

    const result = click ? undefined : marqueeSelection(area, canvas.boxes, canvas.active);
    const cuts = result?.fullRow ? [] : numbers;
    const nextItems = result?.items ?? [];

    if (click && event.shiftKey && drag.number && canvas.mix?.toggleActive(drag.number)) return;

    if (
      !click &&
      !result?.fullRow &&
      !nextItems.length &&
      canvas.mix?.marquee(area, event.shiftKey)
    )
      return;

    if (cuts.length === 0 && nextItems.length === 0) {
      if (!event.shiftKey || (selection === undefined && canvas.selected.length === 0))
        canvas.choose(undefined);

      return;
    }

    const [first, ...rest] = cuts;

    const nextTarget: StoryTarget | undefined =
      first === undefined
        ? undefined
        : {
            selected: [first, ...rest],
            ...(!click && drag.frame && !rest.length && marked(drag.frame, drag.from, to)),
          };

    if (
      event.shiftKey &&
      !selection?.figures &&
      (selection !== undefined || canvas.selected.length > 0)
    ) {
      const items = [...new Set([...canvas.selected, ...nextItems])];

      if (nextTarget !== undefined && selection !== undefined) {
        const low = Math.min(nextTarget.selected[0]!, selection.selected[0]!);
        const high = Math.max(nextTarget.selected.at(-1)!, selection.selected.at(-1)!);

        canvas.choose({
          target: {
            selected: [low, ...Array.from({ length: high - low }, (_, i) => i + low + 1)],
          },
          items,
        });

        return;
      }

      canvas.choose({ target: nextTarget ?? selection, items });

      return;
    }

    canvas.choose({ target: nextTarget, items: nextItems });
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
