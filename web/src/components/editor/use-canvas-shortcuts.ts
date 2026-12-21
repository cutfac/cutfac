import { useReactFlow, useViewportStore } from "@xyflow/react";
import { Option, Predicate } from "effect";
import { useEffect, useEffectEvent } from "react";
import { toast } from "sonner";

import { canvasLookup } from "../../../../src/core/canvasLayout.ts";
import { desktop, type EditCommand } from "../../desktop.ts";
import { useMessages } from "../../i18n/index.ts";
import type { CanvasCommand } from "../../lib/canvas-commands.ts";
import {
  canvasBlocked,
  canvasShortcut,
  canvasSpacePan,
  type CanvasFocus,
  type CanvasGuard,
  type CanvasShortcut,
} from "../../lib/canvas-shortcuts.ts";
import { modHeld, OVERLAY, TYPING, useEditCommands } from "../../lib/edit-commands.ts";
import { visibleRect } from "./canvas-board.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { clipboardText, readFigures } from "./figures/figure-clipboard.ts";
import { figureCommands } from "./figures/figure-commands.ts";
import { figureTools } from "./figures/figure-tools.ts";
import { usePlanning } from "./planning-context.ts";
import { useStoryInteraction } from "./story-interaction.tsx";

const CONTROL =
  "button, a[href], summary, select, [role='button'], [role='checkbox'], [role='switch'], [role='tab'], [role='menuitem'], [role='option']";

function focusOf(element: Element): CanvasFocus {
  if (element === element.ownerDocument.body) return "body";

  if (!element.closest("[data-story-canvas]")) return "outside";

  if (element.closest(CONTROL)) return "control";

  return element.closest("[data-story-pane]") ? "pane" : "canvas";
}

export function focusCanvasPane(doc: Document) {
  doc.querySelector<HTMLElement>("[data-story-pane]")?.focus({ preventScroll: true });
}

function guard(doc: Document, event?: KeyboardEvent | ClipboardEvent): CanvasGuard {
  const { editing, gesture } = figureTools.get();
  const element = doc.activeElement;

  const target =
    doc.defaultView && event?.target instanceof doc.defaultView.Element ? event.target : element;

  const key = event && "isComposing" in event ? event : undefined;
  const copying = event?.type === "copy" || event?.type === "cut";

  return {
    focus: element ? focusOf(element) : "outside",
    copying,
    textSelected: copying && doc.getSelection()?.isCollapsed === false,
    editable: !!element?.closest(`${TYPING}, select`) || !!target?.closest(`${TYPING}, select`),
    overlay: !!doc.querySelector(OVERLAY),
    editing: !!editing,
    gesture,
    defaultPrevented: !!event?.defaultPrevented,
    isComposing: !!key?.isComposing,
    keyCode: key?.keyCode ?? 0,
  };
}

export function useFigureCommands(locked: boolean, layoutLocked: boolean) {
  const { canvas, page, commitCanvas, updateShot, cutEditing } = usePlanning()!;
  const { state, dispatch } = useStoryInteraction();
  const t = useMessages().canvasFigures;
  const flow = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  const asking = state.matches({ ready: "asking" });
  const plan = page.kind === "board" ? page.plan : undefined;

  return figureCommands({
    items: canvas.items,
    selection: asking
      ? { target: state.context.selection, items: state.context.items }
      : { target: undefined, items: [] },
    select: (choice) => dispatch(choice ? { type: "select", ...choice } : { type: "cancel" }),
    plan,
    locked: locked || !cutEditing,
    layoutLocked: layoutLocked || state.matches("submitting"),
    lookup: canvasLookup(canvas.items, page.book),
    visible: () => {
      const box = visibleRect(flow.getViewport(), { width, height });

      return { x: box.x, y: box.y, w: box.width, h: box.height };
    },
    notify: (reason) => toast(t[reason]),
    commitCanvas,
    updateShot,
  });
}

/** Writes the selection to the clipboard; a cut removes it only once the clipboard reads it back. */
export function transferFigures(
  data: Pick<DataTransfer, "getData" | "setData">,
  cut: boolean,
  edit: Pick<ReturnType<typeof figureCommands>, "copy" | "remove">,
): boolean {
  const text = Option.flatMap(edit.copy(), clipboardText);

  if (Option.isNone(text)) return false;
  data.setData("text/plain", text.value);

  if (cut && data.getData("text/plain") === text.value) edit.remove();

  return true;
}

export function useCanvasShortcuts(
  actions: Record<CanvasShortcut | EditCommand, CanvasCommand>,
  edit: ReturnType<typeof figureCommands>,
  openLocal: () => void,
  onSpacePan: (held: boolean) => void,
) {
  const view = useCanvasWindow();

  useEditCommands((command) => {
    const action = actions[command];

    if (action.disabled || canvasBlocked(guard(view.document))) return;
    action.run();
  }, view);

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const { code, key, shiftKey, metaKey, ctrlKey, altKey } = event;
    const doc = view.document;

    if (
      !desktop &&
      view !== window &&
      code === "KeyK" &&
      (metaKey || ctrlKey) &&
      !altKey &&
      !shiftKey
    ) {
      event.preventDefault();
      openLocal();

      return;
    }

    const input = {
      ...guard(doc, event),
      code,
      key,
      shiftKey,
      metaKey,
      ctrlKey,
      altKey,
      drawing: !!figureTools.get().tool,
    };

    if (canvasBlocked(input)) return;

    const styleButton = doc.activeElement?.closest<HTMLButtonElement>("[data-figure-style] button");

    if (styleButton && code === "Escape" && !input.drawing) {
      event.preventDefault();
      focusCanvasPane(doc);

      return;
    }

    if ((code === "Enter" || code === "NumpadEnter") && input.focus === "control") return;

    if (code === "Space") {
      if (actions.pan.disabled || !canvasSpacePan(input)) return;
      event.preventDefault();

      if (!event.repeat) onSpacePan(true);

      return;
    }

    const shortcut = canvasShortcut(input);

    if (Option.isNone(shortcut)) return;
    const command = shortcut.value;

    if (!Predicate.isString(command)) {
      if (!edit.canNudge || styleButton) return;
      event.preventDefault();
      edit.nudge(command);

      return;
    }

    if (command === "selectAll" && !modHeld(event)) return;
    const action = actions[command];

    if (action.disabled && command !== "duplicate") return;
    event.preventDefault();

    if (action.disabled || (event.repeat && command !== "zoomIn" && command !== "zoomOut")) return;

    action.run();
  });

  const clipboard = useEffectEvent((event: ClipboardEvent) => {
    const data = event.clipboardData;

    if (!data || canvasBlocked(guard(view.document, event))) return;

    if (event.type === "paste") {
      const content = readFigures(data.getData("text/plain"));

      if (Option.isSome(content) && edit.paste(content.value) !== undefined) event.preventDefault();

      return;
    }

    if (event.type === "cut" && !edit.canRemove) return;

    if (transferFigures(data, event.type === "cut", edit)) event.preventDefault();
  });

  useEffect(() => {
    const doc = view.document;
    const pane = doc.querySelector<HTMLElement>("[data-story-pane]");
    const addTabIndex = pane && !pane.hasAttribute("tabindex");

    if (addTabIndex) pane.tabIndex = -1;

    // Drawing and marquee gestures cancel pointerdown, including its native focus change.
    const captured = (event: PointerEvent) => {
      if (event.target !== pane) return;
      doc.getSelection()?.removeAllRanges();
      focusCanvasPane(doc);
    };

    const down = (event: KeyboardEvent) => keyDown(event);
    const transfer = (event: ClipboardEvent) => clipboard(event);
    const release = () => onSpacePan(false);

    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") release();
    };

    // Before the editor and the story's bubbling window listeners.
    pane?.addEventListener("gotpointercapture", captured);
    doc.addEventListener("keydown", down);
    doc.addEventListener("copy", transfer);
    doc.addEventListener("cut", transfer);
    doc.addEventListener("paste", transfer);
    view.addEventListener("keyup", up);
    view.addEventListener("blur", release);

    return () => {
      pane?.removeEventListener("gotpointercapture", captured);

      if (addTabIndex) pane.removeAttribute("tabindex");
      doc.removeEventListener("keydown", down);
      doc.removeEventListener("copy", transfer);
      doc.removeEventListener("cut", transfer);
      doc.removeEventListener("paste", transfer);
      view.removeEventListener("keyup", up);
      view.removeEventListener("blur", release);
    };
  }, [view, onSpacePan]);
}
