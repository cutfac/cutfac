import type { EditorSessions } from "../lib/editor-sessions.ts";

/**
 * How a sidebar video row opens as a background tab, from a modified click or its menu. Only
 * while an editor is open, as the board has no tab strip to put it in.
 */
export function rowBackground(
  id: string,
  editing: string | undefined,
  sessions: Pick<EditorSessions, "openInBackground">,
): (() => void) | undefined {
  return editing === undefined ? undefined : () => sessions.openInBackground(id);
}

/** A row's hover title: where the video stands, and, with a tab strip, how to open it in a new tab. */
export function rowTitle(title: string, newTabHint: string | undefined): string {
  return newTabHint === undefined ? title : `${title}\n${newTabHint}`;
}
