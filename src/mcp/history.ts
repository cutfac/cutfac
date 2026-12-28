import { Effect, Option, Schema } from "effect";
import { Toolkit } from "effect/ai";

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

    const step =
      (direction: "undo" | "redo") =>
      ({ id, ifMatch, entry }: typeof Step.Type) =>
        run.write(
          Effect.gen(function* () {
            const [{ currentRevision }, history, { loadHistory }] = yield* Effect.promise(() =>
              Promise.all([
                import("../core/compositionRevision.ts"),
                import("../core/history.ts"),
                import("../core/historyStore.ts"),
              ]),
            );

            const before = (item: Item) =>
              Effect.gen(function* () {
                yield* guardRun().pipe(Effect.provideService(McpRun, mcpRun));
                yield* history.checkNoLiveRun(item);
              });

            const updated = yield* (direction === "undo" ? history.undo : history.redo)(
              id,
              ifMatch,
              entry,
              before,
            );

            const historyDoc = yield* loadHistory(updated);
            const film = yield* currentRevision(updated);
            const { cursor, entries } = historyDoc.doc;

            return {
              id: updated.id,
              cursor,
              entries: entries.length,
              canUndo: cursor > 0,
              canRedo: cursor < entries.length,
              revisions: {
                item: updated.revision,
                history: historyDoc.revision,
                film: Option.isSome(film) ? film.value.revision : NO_REVISION,
              },
            };
          }),
        );

    return HistoryToolkit.of({ undo_item: step("undo"), redo_item: step("redo") });
  }),
);
