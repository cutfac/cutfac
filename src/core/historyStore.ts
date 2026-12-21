import { Effect, Option, Schema } from "effect";

import { fromYamlString } from "./configText.ts";
import { Conflict, WorkspaceError } from "./errors.ts";
import { HistoryDoc, type HistoryEntry } from "./historySchema.ts";
import { withItemLease } from "./itemLock.ts";
import { NO_REVISION, textRevision } from "./itemRevision.ts";
import type { Item } from "./items.ts";
import { Workspace } from "./workspace.ts";

/** Item subfolder with history.yaml and the media versions that are not edit snapshots. */
export const HISTORY_DIR = "history";

/** Changes kept for undo. Older ones drop off; the versions they point at stay listed. */
export const MAX_ENTRIES = 200;

const EMPTY: HistoryDoc = { cursor: 0, entries: [], versions: [], heads: {} };

const historyFile = (item: Pick<Item, "dir">) => `${item.dir}/${HISTORY_DIR}/history.yaml`;

const flow = Schema.fromJsonString(HistoryDoc, { space: 2 });

const parseHistory = Schema.decodeEffect(
  Schema.Union([flow, fromYamlString(Schema.NullOr(HistoryDoc))]),
);

const historyError = (file: string) => (error: Schema.SchemaError) =>
  new WorkspaceError({ message: `${file}: ${error.message}` });

/** The history and the token of the text it was decoded from; none without history.yaml. */
export const loadHistory = Effect.fn("history.loadHistory")(function* (item: Pick<Item, "dir">) {
  const ws = yield* Workspace;
  const file = historyFile(item);

  if (!(yield* ws.exists(file))) return { doc: EMPTY, revision: NO_REVISION };
  const text = yield* ws.readText(file);
  const doc = yield* parseHistory(text).pipe(Effect.mapError(historyError(file)));

  return { doc: doc ?? EMPTY, revision: yield* textRevision(text) };
});

export const readHistory = Effect.fn("history.readHistory")(function* (item: Pick<Item, "dir">) {
  return (yield* loadHistory(item)).doc;
});

export type SaveHistory = (doc: HistoryDoc) => Effect.Effect<void, WorkspaceError | Conflict>;

const LOST =
  "Another process took this video's history over while Cutfac was saving it. Read it again and retry.";

/**
 * Read-modify-write an item's history, one writer at a time per item across processes, so changes
 * recorded together do not drop each other's entries. `change` writes with the `save` it is given,
 * as often as it needs, and gets the token of the history it was handed. Not reentrant, and the
 * history is locked before item.yaml: `change` may use `mutateItem`, but nothing inside
 * `mutateItem` may come here.
 */
export const mutateHistory = Effect.fn("history.mutateHistory")(function* <A, E, R>(
  item: Item,
  change: (doc: HistoryDoc, save: SaveHistory, revision: string) => Effect.Effect<A, E, R>,
) {
  const ws = yield* Workspace;

  return yield* withItemLease("history", item, (lease) =>
    Effect.gen(function* () {
      const { doc, revision } = yield* loadHistory(item);
      const file = historyFile(item);

      const held = lease.check.pipe(
        Effect.catchTag("LockLost", () => Effect.fail(new Conflict({ message: LOST }))),
      );

      const encode = (next: HistoryDoc) =>
        // JSON is valid YAML 1.2 and avoids rebuilding a YAML syntax tree for each frame edit.
        next.versions.some((v) => v.revision !== undefined)
          ? Schema.encodeEffect(flow)(next).pipe(Effect.mapError(historyError(file)), Effect.asSome)
          : Effect.succeed(Option.none<string>());

      return yield* change(
        doc,
        (next) =>
          Effect.gen(function* () {
            const text = yield* encode(next);

            yield* held;

            if (Option.isSome(text)) return yield* ws.writeText(file, text.value);

            return yield* ws.writeYaml(file, HistoryDoc, next);
          }),
        revision,
      );
    }),
  );
});

/** Add a change at the cursor. Changes that could still have been redone are dropped. */
export function pushEntry(doc: HistoryDoc, entry: HistoryEntry): HistoryDoc {
  const entries = [...doc.entries.slice(0, doc.cursor), entry];
  const dropped = Math.max(0, entries.length - MAX_ENTRIES);

  return { ...doc, entries: entries.slice(dropped), cursor: entries.length - dropped };
}
