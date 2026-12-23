import {
  useContext,
  useCallback,
  useState,
  useSyncExternalStore,
  type SetStateAction,
} from "react";

import { EditorContext } from "./editor-context.ts";
import type { SessionFields } from "./editor-fields.ts";
import { EditorSession } from "./editor-session.ts";

export function useEditorSession() {
  const session = useContext(EditorContext);

  if (!session) throw new Error("Missing editor session.");

  return session;
}

export function useSessionField<K extends keyof SessionFields>(key: K) {
  const session = useContext(EditorContext);
  const [local] = useState(() => session ?? new EditorSession());
  const read = () => local.get(key);
  const value = useSyncExternalStore(local.subscribe, read, read);

  const update = useCallback(
    (change: SetStateAction<SessionFields[K]>) => local.set(key, change),
    [local, key],
  );

  return [value, update] as const;
}
