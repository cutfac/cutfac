import { Effect, Option, Schema } from "effect";
import { Toolkit } from "effect/ai";

import { currentRevision } from "../core/compositionRevision.ts";
import { checkNoLiveRun, redo, undo } from "../core/history.ts";
import { loadHistory } from "../core/historyStore.ts";
import { IfMatch, NO_REVISION } from "../core/itemRevision.ts";
import type { Item } from "../core/items.ts";
import { McpRun, guardRun } from "./runGuard.ts";
import { Id, tool, toolRunner } from "./tool.ts";

const Step = Schema.Struct({
  id: Id,
  ifMatch: Schema.optionalKey(IfMatch),
  entry: Schema.optionalKey(Schema.NonEmptyString),
});

const options = {
  overwrites: true,
  parameters: Step,
  success: Schema.Struct({
    id: Id,
    cursor: Schema.Int,
    entries: Schema.Int,
    canUndo: Schema.Boolean,
    canRedo: Schema.Boolean,
    revisions: Schema.Struct({ item: Schema.String, history: Schema.String, film: Schema.String }),
  }),
};

export const HistoryToolkit = Toolkit.make(
  tool("undo_item", {
    ...options,
    description:
      "Undo the latest history entry on an item (composition, media, or item details). Refuses if there is nothing to undo, an agent is working on the item, a lock is busy, or the revision or entry does not match.",
  }),
  tool("redo_item", {
    ...options,
    description:
      "Redo the next undone history entry on an item. Refuses if there is nothing to redo, an agent is working on the item, a lock is busy, or the revision or entry does not match.",
  }),
);

export const historyHandlers = HistoryToolkit.toLayer(
  Effect.gen(function* () {
    const run = yield* toolRunner;
    const mcpRun = yield* McpRun;

    const before = Effect.fnUntraced(function* (item: Item) {
      yield* guardRun().pipe(Effect.provideService(McpRun, mcpRun));
      yield* checkNoLiveRun(item);
    });

    const step =
      (direction: typeof undo) =>
      ({ id, ifMatch, entry }: typeof Step.Type) =>
        run.write(
          Effect.gen(function* () {
            const updated = yield* direction(id, ifMatch, entry, before);
            const history = yield* loadHistory(updated);
            const film = yield* currentRevision(updated);
            const { cursor, entries } = history.doc;

            return {
              id: updated.id,
              cursor,
              entries: entries.length,
              canUndo: cursor > 0,
              canRedo: cursor < entries.length,
              revisions: {
                item: updated.revision,
                history: history.revision,
                film: Option.isSome(film) ? film.value.revision : NO_REVISION,
              },
            };
          }),
        );

    return HistoryToolkit.of({ undo_item: step(undo), redo_item: step(redo) });
  }),
);
