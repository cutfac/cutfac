import { Option } from "effect";

export type CanvasShortcut =
  | "select"
  | "pan"
  | "note"
  | "fit"
  | "fitSelection"
  | "zoom100"
  | "zoomIn"
  | "zoomOut";

export type CanvasFocus = "body" | "pane" | "control" | "canvas" | "outside";

export interface ShortcutKey {
  code: string;
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  editable: boolean;
  focus?: CanvasFocus;
}

function blocked(event: ShortcutKey) {
  return (
    event.focus === "outside" ||
    event.editable ||
    event.isComposing ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey
  );
}

export function canvasSpacePan(event: ShortcutKey): boolean {
  return (
    event.code === "Space" && (event.focus === "body" || event.focus === "pane") && !blocked(event)
  );
}

export function canvasShortcut(event: ShortcutKey): Option.Option<CanvasShortcut> {
  if (blocked(event)) return Option.none();

  switch (event.code) {
    case "KeyV":
      return Option.some("select");
    case "KeyH":
      return Option.some("pan");
    case "KeyN":
      return Option.some("note");
    case "Digit1":
      if (event.shiftKey) return Option.some("fit");
      break;
    case "Digit2":
      if (event.shiftKey) return Option.some("fitSelection");
      break;
    case "Digit0":
      if (event.shiftKey) return Option.some("zoom100");
      break;
  }

  if (event.key === "+" || event.key === "=") return Option.some("zoomIn");

  if (event.key === "-" || event.key === "−") return Option.some("zoomOut");

  return Option.none();
}
