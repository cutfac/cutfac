import { useEffect } from "react";

import { onAgentRun, type RunMessage } from "../../api.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import { reduceRunStream } from "../../lib/run.ts";

export function useRunStream(id: string, session: EditorSession) {
  useEffect(() => {
    const pending: Array<RunMessage | "open"> = [];
    let frame: number | undefined;

    const apply = () => {
      const batch = pending.splice(0);

      if (batch.length > 0) session.setRun((current) => batch.reduce(reduceRunStream, current));
    };

    const receive = (update: RunMessage | "open") => {
      pending.push(update);

      if (document.hidden) {
        apply();

        return;
      }

      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        apply();
      });
    };

    const unsubscribe = onAgentRun(id, receive, () => receive("open"));

    return () => {
      unsubscribe();

      if (frame !== undefined) cancelAnimationFrame(frame);

      apply();
    };
  }, [id, session]);
}
