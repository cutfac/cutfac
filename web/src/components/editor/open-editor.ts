import type { ItemDetail } from "../../api.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import type { StoryPick } from "../../lib/storyboard.ts";

/** What the editor open on a session shares with work begun in an editor since closed. */
export interface OpenEditor {
  readonly item: ItemDetail | undefined;
  /** Its canvas window, which closes with it. */
  readonly window: Window | undefined;
  /** Reads its item again from the workspace. */
  readonly reload: () => void;
}

export interface EditorEntry {
  current: OpenEditor;
}

/** Where a result takes the editor, and the planning page its item must have first, if any. */
export interface Landing {
  readonly go: () => void;
  readonly needs?: StoryPick | undefined;
}

const editors = new WeakMap<EditorSession, EditorEntry>();

const waiting = new WeakMap<EditorSession, Set<Landing>>();

export const openOn = (session: EditorSession) => editors.get(session)?.current;

/** The editor open on `session` now, to tell later whether work begun in it outlived it. */
export const editorOn = (session: EditorSession) => editors.get(session);

export function openEditor(session: EditorSession, entry: EditorEntry) {
  editors.set(session, entry);

  return () => {
    if (editors.get(session) === entry) editors.delete(session);
  };
}

/** Whether `item` has the planning page `pick` opens: its request and the version it names. */
const opens = (item: ItemDetail, pick: StoryPick) =>
  item.doc.feedback.some((entry) => entry.id === pick.id) &&
  (pick.version === undefined ||
    item.planning?.versions.some((v) => v.id === pick.version) === true);

/**
 * Lands the result of work begun in the editor `begun`. While that editor is open, `show` puts the
 * result's item in it and `follow` goes to the result, as always. Once it has closed, as after a tab
 * switch, the result's item may be older than what the editor open now shows, so that editor reads
 * its item again from the workspace instead, and the result is followed once that item has it.
 */
export function landResult(
  session: EditorSession,
  begun: EditorEntry | undefined,
  show: () => void,
  follow: () => Landing | undefined,
) {
  const same = editors.get(session) === begun;

  if (same) show();
  const landing = follow();

  if (landing === undefined) return;
  const open = openOn(session);
  const { needs } = landing;

  if (same || needs === undefined || (open?.item !== undefined && opens(open.item, needs)))
    return landing.go();

  waiting.set(session, (waiting.get(session) ?? new Set<Landing>()).add(landing));
  open?.reload();
}

/** Follows the results that waited for `item`, which the editor open on `session` shows now. */
export function showing(session: EditorSession, item: ItemDetail) {
  const landings = waiting.get(session);

  for (const landing of landings ?? []) {
    if (landing.needs === undefined || !opens(item, landing.needs)) continue;
    landings?.delete(landing);
    landing.go();
  }
}
