import { type Crypto, Cause, Effect, Option, Ref } from "effect";

import { snapshotAfter } from "./editSnapshots.ts";
import { type Item, getItem, listItemIds, mutateItem, updateFeedback } from "./items.ts";
import { processAlive } from "./runOwnership.ts";
import type { AgentRun } from "./schema.ts";
import { nowIso } from "./time.ts";
import type { Workspace } from "./workspace.ts";

type RunIdentity = Pick<AgentRun, "id" | "host">;

const sameRunningRun = (run: AgentRun | undefined, read: RunIdentity): run is AgentRun =>
  run?.status === "running" && run.id === read.id && run.host === read.host;

const settleRun = Effect.fnUntraced(function* (
  itemId: string,
  feedbackId: string,
  read: RunIdentity,
) {
  const current = yield* getItem(itemId);
  const entry = current.doc.feedback.find((feedback) => feedback.id === feedbackId);

  if (entry === undefined || !sameRunningRun(entry.run, read)) return false;

  const hasBefore =
    entry.baseline !== undefined ||
    entry.context?.before !== undefined ||
    entry.context?.beforeRevision !== undefined;

  if (hasBefore) {
    yield* snapshotAfter(itemId, feedbackId, (f) => sameRunningRun(f.run, read)).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not save the result of an interrupted run", Cause.pretty(cause)),
      ),
    );
  }

  const finishedAt = yield* nowIso;

  const item = yield* mutateItem(itemId, (doc) => {
    const run = doc.feedback.find((feedback) => feedback.id === feedbackId)?.run;

    if (!sameRunningRun(run, read)) return Effect.succeed(doc);

    return updateFeedback(doc, itemId, feedbackId, (latest) => ({
      ...latest,
      run: { ...run, status: "stopped", interrupted: true, finishedAt },
    }));
  });

  const run = item.doc.feedback.find((feedback) => feedback.id === feedbackId)?.run;

  return run?.status === "stopped" && run.interrupted === true && run.finishedAt === finishedAt;
});

/** On app start: settle runs whose process is gone. Waiting requests are left as they are. */
export const settleInterruptedRuns = (
  isLive: (itemId: string, feedbackId: string) => Effect.Effect<boolean>,
): Effect.Effect<number, never, Workspace | Crypto.Crypto> =>
  Effect.gen(function* () {
    const ids = yield* listItemIds().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not list items to settle runs", Cause.pretty(cause)).pipe(
          Effect.as([]),
        ),
      ),
    );

    const settled = yield* Ref.make(0);

    for (const id of ids) {
      const read = yield* getItem(id).pipe(
        Effect.asSome,
        Effect.catchCause((cause) =>
          Effect.logWarning(`Could not read item ${id} to settle runs`, Cause.pretty(cause)).pipe(
            Effect.as(Option.none<Item>()),
          ),
        ),
      );

      if (Option.isNone(read)) continue;

      const item = read.value;

      for (const feedback of item.doc.feedback) {
        const run = feedback.run;

        if (feedback.waiting !== undefined || run?.status !== "running") continue;

        if (run.host === process.pid) {
          if (yield* isLive(item.id, feedback.id)) continue;
        } else if (run.host !== undefined && (yield* processAlive(run.host))) {
          continue;
        }

        const done = yield* settleRun(item.id, feedback.id, {
          id: run.id,
          host: run.host,
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not settle an interrupted run", Cause.pretty(cause)).pipe(
              Effect.as(false),
            ),
          ),
        );

        if (done) yield* Ref.update(settled, (count) => count + 1);
      }
    }

    return yield* Ref.get(settled);
  }).pipe(Effect.withSpan("runRecovery.settleInterruptedRuns"));
