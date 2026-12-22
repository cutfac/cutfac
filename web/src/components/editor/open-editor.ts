import type { ItemDetail } from "../../api.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import { itemStore } from "../../lib/item-store.ts";
import type { StoryPick } from "../../lib/storyboard.ts";

interface Landing {
  readonly go: () => void;
  readonly needs: Pick<StoryPick, "id" | "version">;
}

const windows = new WeakMap<EditorSession, Window>();

export const openOn = (session: EditorSession) => windows.get(session);

export function showWindow(session: EditorSession, child: Window) {
  windows.set(session, child);

  return () => {
    if (windows.get(session) === child) windows.delete(session);
  };
}

const opens = (item: ItemDetail, pick: Landing["needs"]) =>
  !item.planningError &&
  item.doc.feedback.some((entry) => entry.id === pick.id) &&
  (pick.version === undefined ||
    item.planning?.versions.some((v) => v.id === pick.version) === true);

/** A receipt can lose its ticket even in the original editor. Never open a page on faith. */
export async function landResult(item: ItemDetail, follow: () => Landing | undefined) {
  const store = itemStore(item.id, item);
  const ticket = store.ticket();

  for (const read of [store.settled, store.refresh]) {
    try {
      await read();
    } catch {
      return;
    }

    const current = store.data;

    if (!store.current(ticket) || !current || current.doc.created !== item.doc.created) return;

    if (store.dirty) continue;
    const landing = follow();

    if (!landing) return;

    if (opens(current, landing.needs)) return landing.go();
  }
}
