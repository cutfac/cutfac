export interface LinkClickEvent {
  readonly button?: number | undefined;
  readonly metaKey?: boolean | undefined;
  readonly ctrlKey?: boolean | undefined;
  readonly shiftKey?: boolean | undefined;
  readonly altKey?: boolean | undefined;
  preventDefault(): void;
}

export interface LinkClickActions {
  /** Opens the link as a background tab, when it names a video with a tab strip to put it in. */
  readonly openInBackground?: (() => void) | undefined;
  /** Goes to the link in this window, for a modified click with no background tab to use. */
  readonly navigate: () => void;
  /** Closes the narrow-screen sidebar, as a plain click does. */
  readonly close?: (() => void) | undefined;
}

/**
 * A sidebar link click: a plain click navigates as the link does, while a modified click (⌘, Ctrl,
 * Shift or Alt) or a middle click opens the link in the app instead of a new browser window, which
 * would put a second editor on the same workspace. A right click is left alone for its menu.
 */
export function handleLinkClick(event: LinkClickEvent, actions: LinkClickActions): void {
  if (event.button !== undefined && event.button !== 0 && event.button !== 1) return;

  const newTab =
    event.button === 1 ||
    event.metaKey === true ||
    event.ctrlKey === true ||
    event.shiftKey === true ||
    event.altKey === true;

  if (!newTab) {
    actions.close?.();

    return;
  }

  event.preventDefault();
  (actions.openInBackground ?? actions.navigate)();
}
