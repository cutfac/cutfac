import { Option } from "effect";
import { useEffect, useRef } from "react";

import { LiveComposition } from "../../../../src/core/composition.ts";
import { api, q, request as requestJson, type ItemDetail, type MediaVersion } from "../../api.ts";
import type { EditCommand } from "../../lib/edit-commands.ts";
import { historyTarget, type HistoryPosition } from "../../lib/history-preview.ts";
import { sendFailed } from "../../lib/notify.ts";
import {
  cancelCause,
  markCause,
  noteLocalRevision,
  trackLocalSave,
} from "../../lib/paint-timing.ts";

const PREVIEW_LIMIT = 4;

const previewKey = (id: string, revision: string) => `${id}:${revision}`;

/**
 * Undo, redo, and versions put back. Each shows in the media and the history themselves, as in
 * other editors, so none needs a toast.
 */
export function useItemHistory(
  onItem: (item: ItemDetail) => void,
  item: ItemDetail | undefined,
  current: HistoryPosition | undefined,
  showComposition: (doc: LiveComposition) => LiveComposition | undefined,
  reloadComposition: () => void,
) {
  // Presses while a step is on its way would undo from a state the server has moved past.
  const pending = useRef(false);
  const previews = useRef(new Map<string, LiveComposition>());
  const itemId = item?.id;
  const history = item?.history;
  const output = current?.output;
  const revision = current?.revision;

  useEffect(() => {
    if (
      itemId === undefined ||
      history === undefined ||
      output === undefined ||
      revision === undefined
    )
      return;

    const position = { output, revision };

    const targets = [
      historyTarget(history, "undo", position),
      historyTarget(history, "redo", position),
    ]
      .flatMap(Option.toArray)
      .filter((target) => !previews.current.has(previewKey(itemId, target)));

    if (targets.length === 0) return;

    const abort = new AbortController();

    for (const target of new Set(targets)) {
      void requestJson(
        LiveComposition,
        "/api/item/composition" + q(itemId) + "&revision=" + encodeURIComponent(target),
        { signal: abort.signal },
      ).then(
        (doc) => {
          if (abort.signal.aborted) return;
          const key = previewKey(itemId, target);
          previews.current.delete(key);
          previews.current.set(key, doc);

          for (const oldest of previews.current.keys()) {
            if (previews.current.size <= PREVIEW_LIMIT) break;
            previews.current.delete(oldest);
          }
        },
        () => undefined,
      );
    }

    return () => abort.abort();
  }, [itemId, history, output, revision]);

  /** Resolves to whether the change went through. */
  function send(work: () => Promise<ItemDetail>): Promise<boolean> {
    if (pending.current) return Promise.resolve(false);

    pending.current = true;

    const sent = work().then(onItem);

    sent.catch(sendFailed);

    return sent
      .then(
        () => true,
        () => false,
      )
      .finally(() => {
        pending.current = false;
      });
  }

  return {
    step: (command: EditCommand, id: string) => {
      markCause("history");

      const target =
        history !== undefined && current !== undefined && itemId === id
          ? Option.getOrUndefined(historyTarget(history, command, current))
          : undefined;

      if (!pending.current && target !== undefined) noteLocalRevision(target);

      const cached =
        !pending.current && target !== undefined
          ? previews.current.get(previewKey(id, target))
          : undefined;

      let previous: LiveComposition | undefined;

      if (cached !== undefined && target !== undefined) {
        if (cached.revision !== target) noteLocalRevision(cached.revision);

        previous = showComposition(cached);
      }

      const shown = cached !== undefined;

      const work = () => {
        const sent = command === "undo" ? api.undo(id) : api.redo(id);

        return trackLocalSave(sent);
      };

      void send(work).then((ok) => {
        if (!ok) {
          cancelCause("history");

          if (previous !== undefined) showComposition(previous);

          if (shown) reloadComposition();
        } else if (shown) reloadComposition();
      });
    },
    restore: (id: string, version: MediaVersion) =>
      send(() => trackLocalSave(api.restoreVersion(id, version.id))),
  };
}
