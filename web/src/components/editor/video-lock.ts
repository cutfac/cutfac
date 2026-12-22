import { useSyncExternalStore } from "react";

import { type EditorSession, useEditorSession } from "../../lib/editor-session.ts";

class ClipLock {
  readonly #listeners = new Set<() => void>();
  #held = false;

  pending = () => this.#held;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);

    return () => this.#listeners.delete(listener);
  };

  set(held: boolean) {
    this.#held = held;

    for (const listener of this.#listeners) listener();
  }
}

const locks = new WeakMap<EditorSession, ClipLock>();

export function clipLock(session: EditorSession) {
  const existing = locks.get(session);

  if (existing) return existing;
  const lock = new ClipLock();
  locks.set(session, lock);

  return lock;
}

function previewLock(session: EditorSession) {
  if (session.editing() || session.get("mergeFilm")) return "busy";

  if (session.get("previewId") !== undefined) return "previewing";
}

export function videoLock(session: EditorSession) {
  return clipLock(session).pending() ? "busy" : previewLock(session);
}

export function useVideoLock() {
  const session = useEditorSession();
  const lock = clipLock(session);
  const pending = useSyncExternalStore(lock.subscribe, lock.pending, lock.pending);
  const read = () => previewLock(session);
  const preview = useSyncExternalStore(session.subscribe, read, read);

  return pending ? "busy" : preview;
}
