import { Option } from "effect";
import { useEffect, useRef } from "react";

import { LiveComposition } from "../../../../src/core/composition.ts";
import { NO_REVISION } from "../../../../src/core/itemRevision.ts";
import { api, q, request as requestJson, type ItemDetail, type MediaVersion } from "../../api.ts";
import type { EditCommand } from "../../lib/edit-commands.ts";
import { filmStore } from "../../lib/film-store.ts";
import { historyTarget, type HistoryPosition } from "../../lib/history-preview.ts";
import { redoable, undoable } from "../../lib/history.ts";
import { itemStore, StaleWrite, writeItem } from "../../lib/item-store.ts";
import { sendFailed } from "../../lib/notify.ts";
import {
  cancelCause,
  markCause,
  noteLocalRevision,
  trackLocalSave,
} from "../../lib/paint-timing.ts";

const PREVIEW_LIMIT = 4;

const previewKey = (id: string, revision: string) => `${id}:${revision}`;

type Action = { command: EditCommand; entry: string } | { versionId: string };

const entryAt = (item: ItemDetail, command: EditCommand) =>
  Option.getOrUndefined(command === "undo" ? undoable(item.history) : redoable(item.history))?.id;

export function useItemHistory(
  _onItem: (item: ItemDetail) => void,
  item: ItemDetail | undefined,
  current: HistoryPosition | undefined,
  showComposition: (doc: LiveComposition) => void,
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

  async function send(id: string, action: Action): Promise<boolean> {
    if (pending.current || !item || item.id !== id) return false;
    const store = itemStore(id, item);
    const films = filmStore(id);

    const film =
      ("command" in action ? revision : undefined) ?? films.data?.revision ?? NO_REVISION;

    pending.current = true;

    try {
      await Promise.all([store.settled(), films.settled()]);
      const { item: fresh, ifMatch } = store.snapshot(["history"]);

      if (fresh.doc.created !== item.doc.created) return false;

      if (
        fresh.revisions.history !== item.revisions.history ||
        (films.data?.revision ?? NO_REVISION) !== film ||
        ("command" in action && entryAt(fresh, action.command) !== action.entry)
      )
        throw new StaleWrite();

      const match = { ...ifMatch, film };

      const result = await writeItem(id, {
        owns: ["item", "history", "files"],
        send: () =>
          trackLocalSave(
            "command" in action
              ? api[action.command](id, match, action.entry)
              : api.restoreVersion(id, action.versionId, match),
          ),
      });

      films.reload();

      return result !== undefined;
    } catch (error) {
      if (error instanceof StaleWrite) films.reload();
      sendFailed(error);

      return false;
    } finally {
      pending.current = false;
    }
  }

  return {
    step: (command: EditCommand, id: string) => {
      if (pending.current || !item || item.id !== id) return;
      const entry = entryAt(item, command);

      if (entry === undefined) return;
      markCause("history");

      const target =
        current && Option.getOrUndefined(historyTarget(item.history, command, current));

      const cached = target !== undefined && previews.current.get(previewKey(id, target));

      if (target !== undefined) noteLocalRevision(target);

      if (cached) {
        if (cached.revision !== target) noteLocalRevision(cached.revision);
        showComposition(cached);
      }

      void send(id, { command, entry }).then((ok) => {
        if (ok) return;
        cancelCause("history");

        if (cached) reloadComposition();
      });
    },
    restore: (id: string, version: MediaVersion) => send(id, { versionId: version.id }),
  };
}
