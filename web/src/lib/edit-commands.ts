import { Option } from "effect";
import { useEffect, useEffectEvent } from "react";

import { desktop, type EditCommand } from "../desktop.ts";
import { canvasPaletteHost } from "./canvas-commands.ts";

export type { EditCommand } from "../desktop.ts";

/** Apple keyboards say ⌘ where others say Ctrl. */
export const APPLE = /Mac|iPhone|iPad/.test(navigator.userAgent);

export const SHIFT_KEY = APPLE ? "⇧" : "Shift+";

export const MOD_KEY = APPLE ? "⌘" : "Ctrl+";

/** Ctrl is always Ctrl, even on Apple keyboards, where ⌘ shortcuts belong to the app. */
export const CTRL_KEY = APPLE ? "⌃" : "Ctrl+";

export const TAB_KEYS = {
  next: `${CTRL_KEY}Tab`,
  previous: `${CTRL_KEY}${SHIFT_KEY}Tab`,
  nth: `${CTRL_KEY}1–8`,
} as const;

/** Whether ⌘, or Ctrl off Apple keyboards, is held; on a Mac Ctrl and a click is a right click. */
export const modHeld = (event: { metaKey: boolean; ctrlKey: boolean }) =>
  APPLE ? event.metaKey : event.ctrlKey;

export const EDIT_KEYS: Record<EditCommand, string> = {
  undo: `${MOD_KEY}Z`,
  redo: APPLE ? "⇧⌘Z" : "Ctrl+Y",
};

/** Where Undo takes back typing rather than a change to the item. */
export const TYPING =
  "input, textarea, [contenteditable]:not([contenteditable='false']), [role='textbox']";

/** Open dialogs and menus, where Undo would change the item out of sight. */
export const OVERLAY =
  "dialog[open], [role='dialog'], [role='alertdialog'], [role='listbox'], [role='menu']";

const listeners = new Set<(command: EditCommand, source: Window) => void>();

/** Undo and Redo from the keyboard or the app menu, for whatever the screen can undo. */
export function onEditCommand(
  listener: (command: EditCommand) => void,
  view: Window = window,
): () => void {
  const receive = (command: EditCommand, source: Window) => {
    if (source === view) listener(command);
  };

  listeners.add(receive);

  return () => {
    listeners.delete(receive);
  };
}

function dispatch(command: EditCommand, view: Window) {
  if (view.document.activeElement?.closest(OVERLAY)) return;

  for (const listener of listeners) listener(command, view);
}

function commandOf(event: KeyboardEvent): Option.Option<EditCommand> {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return Option.none();

  if (!(event.metaKey || event.ctrlKey) || event.altKey) return Option.none();

  if (event.code === "KeyZ") return Option.some(event.shiftKey ? "redo" : "undo");

  return event.code === "KeyY" && !event.shiftKey ? Option.some("redo") : Option.none();
}

function fromKeyboard(this: Window, event: KeyboardEvent) {
  // The non-Apple desktop menu has Ctrl+Y, not Ctrl+Shift+Z.
  if (desktop && (APPLE || event.code !== "KeyZ" || !event.ctrlKey || !event.shiftKey)) return;
  const command = commandOf(event);

  if (
    Option.isNone(command) ||
    this.document.activeElement?.closest(TYPING) ||
    listeners.size === 0
  )
    return;

  event.preventDefault();
  dispatch(command.value, this);
}

const views = new Set<Window>();

/** Let Undo and Redo from the desktop menu reach `view` while it has the focus. */
export function routeEditCommands(view: Window): () => void {
  views.add(view);

  return () => {
    views.delete(view);
  };
}

/**
 * The app's window with the focus. Electron always sends the command to the opener, even if a
 * canvas window is focused; there it reaches that window's own listeners, never the video's.
 */
function focusedView(): Window {
  const canvas = canvasPaletteHost()?.view;
  const others = canvas === undefined ? views : [canvas, ...views];

  for (const view of others)
    if (view !== window && !view.closed && view.document.hasFocus()) return view;

  return window;
}

/** The desktop menu owns the keys, so text fields get their undo from here too. */
function fromMenu(command: EditCommand) {
  const view = focusedView();
  const doc = view.document;

  if (doc.activeElement?.closest(TYPING)) {
    // Deprecated, but still the one way to reach a field's own undo stack from script.
    doc.execCommand(command);

    return;
  }

  dispatch(command, view);
}

function listen(view: Window) {
  if (!desktop || !APPLE) view.addEventListener("keydown", fromKeyboard);

  return () => view.removeEventListener("keydown", fromKeyboard);
}

/** Start listening for Undo and Redo; call once at startup. */
export function installEditCommands(
  menu: Pick<NonNullable<typeof desktop>, "onEditCommand"> | undefined = desktop,
): () => void {
  const stopMenu = menu?.onEditCommand(fromMenu);
  const stopKeyboard = listen(window);

  return () => {
    stopMenu?.();
    stopKeyboard();
  };
}

/** Hand Undo and Redo, from the keyboard or the app menu, to `listener` while mounted. */
export function useEditCommands(listener: (command: EditCommand) => void, view: Window = window) {
  const onCommand = useEffectEvent(listener);

  useEffect(() => onEditCommand((command) => onCommand(command), view), [view]);
  useEffect(() => {
    if (view !== window) return listen(view);
  }, [view]);
}
