import { Option } from "effect";
import { useEffect, useEffectEvent } from "react";

import type { CanvasCommand } from "../../lib/canvas-commands.ts";
import {
  canvasShortcut,
  canvasSpacePan,
  type CanvasFocus,
  type CanvasShortcut,
} from "../../lib/canvas-shortcuts.ts";
import { useCanvasWindow } from "./canvas-window.tsx";

const TEXT_ENTRY =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='dialog'], [role='alertdialog'], [role='listbox'], [role='menu']";

const CONTROL =
  "button, a[href], summary, select, [role='button'], [role='checkbox'], [role='switch'], [role='tab'], [role='menuitem'], [role='option']";

function focusOf(element: Element): CanvasFocus {
  if (element === element.ownerDocument.body) return "body";

  if (!element.closest("[data-story-canvas]")) return "outside";

  if (element.closest(CONTROL)) return "control";

  return element.closest("[data-story-pane]") ? "pane" : "canvas";
}

export function useCanvasShortcuts(
  actions: Record<CanvasShortcut, CanvasCommand>,
  openLocal: () => void,
  onSpacePan: (held: boolean) => void,
) {
  const view = useCanvasWindow();

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;

    const { code, key, shiftKey, metaKey, ctrlKey, altKey, isComposing } = event;

    if (view !== window && code === "KeyK" && (metaKey || ctrlKey) && !altKey && !shiftKey) {
      event.preventDefault();
      openLocal();

      return;
    }

    const element = view.document.activeElement;

    if (!element) return;

    const input = {
      code,
      key,
      shiftKey,
      metaKey,
      ctrlKey,
      altKey,
      isComposing,
      editable: !!element.closest(TEXT_ENTRY),
      focus: focusOf(element),
    };

    if (code === "Space") {
      if (actions.pan.disabled || !canvasSpacePan(input)) return;
      event.preventDefault();

      if (!event.repeat) onSpacePan(true);

      return;
    }

    const shortcut = canvasShortcut(input);

    if (Option.isNone(shortcut)) return;
    const action = actions[shortcut.value];

    if (action.disabled || (shortcut.value === "note" && event.repeat)) return;
    event.preventDefault();
    action.run();
  });

  useEffect(() => {
    const down = (event: KeyboardEvent) => keyDown(event);
    const release = () => onSpacePan(false);

    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") release();
    };

    view.addEventListener("keydown", down);
    view.addEventListener("keyup", up);
    view.addEventListener("blur", release);

    return () => {
      view.removeEventListener("keydown", down);
      view.removeEventListener("keyup", up);
      view.removeEventListener("blur", release);
    };
  }, [view, onSpacePan]);
}
