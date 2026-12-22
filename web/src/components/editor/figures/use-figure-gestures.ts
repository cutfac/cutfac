import { useReactFlow } from "@xyflow/react";
import { useEffect, useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from "react";

import type { Point } from "../../../../../src/core/figureModel.ts";
import { useCanvasWindow } from "../canvas-window.tsx";
import { applyOutcome, newFigureId, startText } from "./figure-apply.ts";
import type { FigureGestureContext, FigureGestures } from "./figure-contract.ts";
import { figureEngine } from "./figure-engine.ts";
import { modifiersOf, pastThreshold } from "./figure-input.ts";
import { hasLabel } from "./figure-label.ts";
import {
  canvasSpace,
  cutSpace,
  directControl,
  elementOf,
  figureSpace,
  pressFigure,
} from "./figure-press.ts";
import {
  beginDrawing,
  finishSession,
  stepSession,
  type GestureEnv,
  type GestureSpace,
  type Outcome,
  type Sample,
  type Session,
} from "./figure-session.ts";
import { figureMeasure, measureIn } from "./figure-text.ts";
import { figureTools, styleForSpace } from "./figure-tools.ts";

interface Active {
  readonly pointerId: number;
  readonly element: HTMLElement;
  readonly space: GestureSpace;
  readonly session: Session;
  readonly last: Sample;
}

interface Pressed {
  readonly target: Element;
  readonly client: Point;
  readonly time: number;
}

const MODIFIER_KEYS = new Set(["Shift", "Alt", "Meta", "Control"]);

const DOUBLE_CLICK_TIME = 600;

const EDITABLE = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

function swallow(event: Event) {
  event.stopPropagation();
  event.preventDefault();
}

function sampleOf(event: {
  readonly clientX: number;
  readonly clientY: number;
  readonly timeStamp: number;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}): Sample {
  return {
    client: { x: event.clientX, y: event.clientY },
    mods: modifiersOf(event),
    time: event.timeStamp,
  };
}

function envFor(space: GestureSpace): GestureEnv {
  return {
    snapping: figureTools.get().snapping,
    measure: figureMeasure,
    newId: () => newFigureId(space),
  };
}

/** Claiming a press cancels its default, which would otherwise have moved focus here. */
function blurEditable(document: Document) {
  const focused = document.activeElement;
  const view = document.defaultView;

  if (view !== null && focused instanceof view.HTMLElement && focused.matches(EDITABLE))
    focused.blur();
}

/** Only the bare React Flow pane is empty canvas: not a node, a cut, a control or a figure. */
const emptyCanvas = (target: Element) => target.matches(".react-flow__pane");

export function useFigureGestures(ctx: FigureGestureContext): FigureGestures {
  const flow = useReactFlow();
  const view = useCanvasWindow();
  const latest = useRef(ctx);
  const active = useRef<Active | undefined>(undefined);
  const pressed = useRef<Pressed | undefined>(undefined);

  function end() {
    const current = active.current;
    active.current = undefined;
    figureEngine.setLive(undefined);
    figureTools.set({ gesture: false, drag: undefined });

    if (current !== undefined && current.element.hasPointerCapture(current.pointerId))
      current.element.releasePointerCapture(current.pointerId);
  }

  useLayoutEffect(() => {
    figureEngine.reset();

    return () => {
      if (active.current !== undefined) end();
      figureEngine.reset();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- one engine per mounted board
  }, []);

  useLayoutEffect(() => {
    latest.current = ctx;
    figureEngine.setContext(ctx);
  });

  useLayoutEffect(() => measureIn(view), [view]);

  const canvas = () => canvasSpace(latest.current, flow);

  function step(current: Active, sample: Sample) {
    try {
      const next = stepSession(current.session, sample, current.space, envFor(current.space));
      active.current = { ...current, session: next.session, last: sample };
      figureEngine.setLive(next.overlay);
      figureTools.set({ drag: next.drag });
    } catch (error) {
      cancel();
      throw error;
    }
  }

  function cancel() {
    if (active.current !== undefined) end();
  }

  /** Escape: drop the preview but keep the pointer until it is released, so nothing else starts. */
  function abort(current: Active) {
    const { origin, start } = current.session;
    active.current = { ...current, session: { kind: "swallow", origin, start } };
    figureEngine.setLive(undefined);
    figureTools.set({ drag: undefined });
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const current = active.current;

      if (current === undefined || event.isComposing || event.keyCode === 229) return;

      if (event.type === "keydown" && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        abort(current);

        return;
      }

      if (!MODIFIER_KEYS.has(event.key)) return;
      event.preventDefault();
      step(current, { ...current.last, mods: modifiersOf(event) });
    };

    view.addEventListener("keydown", key, true);
    view.addEventListener("keyup", key, true);

    return () => {
      view.removeEventListener("keydown", key, true);
      view.removeEventListener("keyup", key, true);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- reads the gesture through refs
  }, [view]);

  function swallowClick() {
    view.addEventListener("click", swallow, { capture: true, once: true });
    view.requestAnimationFrame(() => view.removeEventListener("click", swallow, true));
  }

  function press(target: Element, sample: Sample) {
    const context = latest.current;
    const tools = figureTools.get();
    const { tool } = tools;

    if (tool === undefined) {
      const space = canvas();

      return pressFigure(
        target,
        sample.client,
        sample.mods.shift,
        context,
        () => space,
        envFor(space),
      );
    }

    if (directControl(target)) return undefined;
    const hit = context.cutAt(sample.client);

    if (hit.kind === "locked") {
      context.notify(hit.reason);

      return {
        session: { kind: "swallow" as const, origin: sample.client, start: sample.client },
        space: canvas(),
        select: undefined,
      };
    }

    const space = hit.kind === "editable" ? cutSpace(hit.ref) : canvas();

    const session = beginDrawing(
      space,
      tool,
      sample,
      envFor(space),
      styleForSpace(tools, space.key.kind),
    );

    return { session, space, select: undefined };
  }

  function claim(event: PointerEvent<HTMLElement>): boolean {
    if (event.button !== 0 || !event.isPrimary) return false;

    cancel();
    const context = latest.current;
    const { ownerDocument } = event.currentTarget;
    const target = elementOf(event.target, ownerDocument.defaultView);
    const sample = sampleOf(event);

    pressed.current =
      target === undefined ? undefined : { target, client: sample.client, time: sample.time };

    if (
      target === undefined ||
      context.layoutLocked ||
      target.closest("[data-figure-editor]") !== null
    )
      return false;

    const started = press(target, sample);

    if (started === undefined) return false;
    figureEngine.beginGesture();
    event.preventDefault();
    event.stopPropagation();
    blurEditable(ownerDocument);
    event.currentTarget.setPointerCapture(event.pointerId);

    if (started.select !== undefined)
      context.select(started.select.ids, started.select.mode, started.space.key);

    active.current = {
      pointerId: event.pointerId,
      element: event.currentTarget,
      space: started.space,
      session: started.session,
      last: sample,
    };

    figureTools.set({ gesture: true });

    return true;
  }

  function move(event: PointerEvent<HTMLElement>) {
    const current = active.current;

    if (current === undefined || event.pointerId !== current.pointerId) return;
    step(current, sampleOf(event));
  }

  function up(event: PointerEvent<HTMLElement>) {
    const current = active.current;

    if (current === undefined || event.pointerId !== current.pointerId) return;
    let outcome: Outcome = { kind: "none" };

    try {
      outcome = finishSession(
        current.session,
        sampleOf(event),
        current.space,
        envFor(current.space),
      );
    } finally {
      end();
      swallowClick();
    }

    applyOutcome(outcome, current.space, latest.current, view);
  }

  /** Pointer capture sends the double click to the pane, so find what was really clicked. */
  function clicked(client: Point, time: number): Element | undefined {
    const last = pressed.current;

    if (
      last !== undefined &&
      last.target.isConnected &&
      time - last.time < DOUBLE_CLICK_TIME &&
      !pastThreshold(last.client, client)
    )
      return last.target;

    return view.document.elementFromPoint(client.x, client.y) ?? undefined;
  }

  function doubleClick(event: MouseEvent<HTMLElement>): boolean {
    const context = latest.current;
    const client = { x: event.clientX, y: event.clientY };
    const target = clicked(client, event.timeStamp);

    if (target === undefined || context.layoutLocked) return false;
    const element = target.closest<HTMLElement | SVGElement>("[data-figure-id]");
    const id = element?.dataset.figureId;

    if (element !== null && id !== undefined) {
      const space = figureSpace(element, client, context, canvas);
      const geom = space?.figures.find((entry) => entry.id === id);

      if (space === undefined || geom === undefined || (geom.kind !== "text" && !hasLabel(geom)))
        return false;

      figureEngine.beginGesture();
      context.select([id], "replace", space.key);
      figureTools.set({ editing: { space: space.key, id } });

      return true;
    }

    if (figureTools.get().tool !== undefined || !emptyCanvas(target)) return false;
    const space = canvas();
    figureEngine.beginGesture();
    startText(space, space.toSpace(client));

    return true;
  }

  return { claim, move, up, cancel, doubleClick };
}
