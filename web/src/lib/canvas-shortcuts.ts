import { Option } from "effect";

import type { FigureKind } from "../../../src/core/canvasFigure.ts";
import type { Point } from "../../../src/core/figureModel.ts";

export type CanvasShortcut =
  | FigureKind
  | "select"
  | "pan"
  | "note"
  | "lock"
  | "snapping"
  | "stroke"
  | "fill"
  | "editText"
  | "selectAll"
  | "delete"
  | "duplicate"
  | "help"
  | "fit"
  | "fitSelection"
  | "zoom100"
  | "zoomIn"
  | "zoomOut";

export type CanvasFocus = "body" | "pane" | "control" | "canvas" | "outside";

export interface CanvasGuard {
  editable: boolean;
  focus?: CanvasFocus;
  isComposing?: boolean;
  keyCode?: number;
  defaultPrevented?: boolean;
  overlay?: boolean;
  editing?: boolean;
  gesture?: boolean;
  copying?: boolean;
  textSelected?: boolean;
}

export interface ShortcutKey extends CanvasGuard {
  code: string;
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  drawing?: boolean;
}

export function canvasBlocked(event: CanvasGuard): boolean {
  return (
    !!event.defaultPrevented ||
    !!event.isComposing ||
    event.keyCode === 229 ||
    !!event.gesture ||
    !!event.editing ||
    !!event.overlay ||
    (!!event.copying && (!!event.textSelected || !event.focus || event.focus === "body")) ||
    event.focus === "outside" ||
    event.editable
  );
}

export function canvasSpacePan(event: ShortcutKey): boolean {
  return (
    event.code === "Space" &&
    (event.focus === "body" || event.focus === "pane") &&
    !(event.metaKey || event.ctrlKey || event.altKey || canvasBlocked(event))
  );
}

export function canvasShortcut(event: ShortcutKey): Option.Option<CanvasShortcut | Point> {
  if (canvasBlocked(event)) return Option.none();
  const { code, metaKey, ctrlKey, altKey, shiftKey } = event;

  if (metaKey || ctrlKey) {
    if (altKey || shiftKey || (metaKey && ctrlKey)) return Option.none();

    if (code === "KeyD") return Option.some("duplicate");

    if (code === "KeyA" && event.focus === "pane") return Option.some("selectAll");

    return Option.none();
  }

  if (altKey) return code === "KeyS" && !shiftKey ? Option.some("snapping") : Option.none();

  if (event.key === "?") return Option.some("help");

  if (event.key === "+" || event.key === "=") return Option.some("zoomIn");

  if (event.key === "-" || event.key === "−") return Option.some("zoomOut");

  const amount = shiftKey ? 5 : 1;

  switch (code) {
    case "ArrowLeft":
      return Option.some({ x: -amount, y: 0 });
    case "ArrowRight":
      return Option.some({ x: amount, y: 0 });
    case "ArrowUp":
      return Option.some({ x: 0, y: -amount });
    case "ArrowDown":
      return Option.some({ x: 0, y: amount });
    case "Delete":
    case "Backspace":
      return Option.some("delete");
    case "Digit1":
      return Option.some(shiftKey ? "fit" : "select");
    case "Digit2":
      return Option.some(shiftKey ? "fitSelection" : "rect");
    case "Digit0":
      return shiftKey ? Option.some("zoom100") : Option.none();
  }

  if (shiftKey) return Option.none();

  switch (code) {
    case "Escape":
      return event.drawing ? Option.some("select") : Option.none();
    case "Enter":
    case "NumpadEnter":
      return Option.some("editText");
    case "KeyQ":
      return Option.some("lock");
    case "KeyS":
      return Option.some("stroke");
    case "KeyG":
      return Option.some("fill");
    case "KeyV":
    case "Numpad1":
      return Option.some("select");
    case "KeyH":
      return Option.some("pan");
    case "KeyN":
      return Option.some("note");
    case "KeyR":
    case "Numpad2":
      return Option.some("rect");
    case "KeyO":
    case "Digit4":
    case "Numpad4":
      return Option.some("ellipse");
    case "KeyA":
    case "Digit5":
    case "Numpad5":
      return Option.some("arrow");
    case "KeyL":
    case "Digit6":
    case "Numpad6":
      return Option.some("line");
    case "KeyT":
    case "Digit8":
    case "Numpad8":
      return Option.some("text");
    default:
      return Option.none();
  }
}
