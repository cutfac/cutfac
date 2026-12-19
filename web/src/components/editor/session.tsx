import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { desktop } from "../../desktop.ts";
import { messages } from "../../i18n/index.ts";
import { EditorContext } from "../../lib/editor-context.ts";
import { EditorSessions } from "../../lib/editor-sessions.ts";
import { readStored } from "../../lib/storage.ts";

export function useEditorSessions(root: string | undefined) {
  const [sessions, setSessions] = useState(() => new EditorSessions());

  useEffect(() => {
    if (!root || sessions.workspace === root) return;
    let active = true;
    const key = `cutfac.editors.${root}`;
    const warn = () => toast.error(messages().item.sessionError, { id: "editor-storage" });

    const save = (json: string) => {
      if (desktop) {
        void desktop.saveEditors(root, json).then((saved) => {
          if (!saved) warn();
        }, warn);

        return;
      }

      try {
        localStorage.setItem(key, json);
      } catch {
        warn();
      }
    };

    const load = desktop ? desktop.loadEditors(root) : Promise.resolve(readStored(key));
    void load.then(
      (json) => {
        if (active) setSessions(new EditorSessions(root, json, save));
      },
      () => {
        if (!active) return;
        warn();
        setSessions(new EditorSessions(root));
      },
    );

    return () => {
      active = false;
    };
  }, [root, sessions]);

  useEffect(() => sessions.dispose, [sessions]);

  return sessions;
}

export function EditorSessionScope({
  sessions,
  id,
  children,
}: {
  sessions: EditorSessions;
  id: string;
  children: ReactNode;
}) {
  const [session] = useState(() => sessions.open(id));
  useLayoutEffect(() => {
    sessions.activate(id);

    return () => session.leave();
  }, [sessions, id, session]);

  return <EditorContext value={session}>{children}</EditorContext>;
}
