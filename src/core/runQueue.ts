import { Array, Effect, Option, Order } from "effect";

import { checkAdoption } from "./adoption.ts";
import { newUuid } from "./crypto.ts";
import { waitingLine, waitingPick, type Waiting } from "./editWaiting.ts";
import type { CutfacError } from "./errors.ts";
import { getItem, mutateItem, updateFeedback, type Item } from "./items.ts";
import type { AgentPick, AgentRun, EditContext, ItemDoc } from "./schema.ts";
import { nowIso } from "./time.ts";

export interface RunInput extends AgentPick {
  readonly itemId: string;
  readonly feedbackId: string;
}

/** The request's context without the earlier run's "after" side, which a retry's result replaces. */
const withoutAfter = (context: EditContext | undefined): EditContext | undefined => {
  if (context === undefined || (context.after === undefined && context.afterRevision === undefined))
    return context;

  const { after: _after, afterRevision: _afterRevision, ...rest } = context;

  return rest;
};

/** An explicit resolve_feedback suggestion takes priority over an older reply footer. */
const keepingSuggestion = (saved: AgentRun | undefined, run: AgentRun): AgentRun =>
  run.status === "done" &&
  run.id !== undefined &&
  saved?.id === run.id &&
  saved.suggestion !== undefined
    ? { ...run, suggestion: saved.suggestion }
    : run;

/** A request with a run is no longer waiting for its turn; the run keeps its model and effort. */
export const setRun = (itemId: string, feedbackId: string, run: AgentRun, finishing = false) =>
  mutateItem(itemId, (doc) => {
    if (finishing) {
      const saved = doc.feedback.find((entry) => entry.id === feedbackId)?.run;

      if (
        saved?.id !== run.id ||
        saved?.host !== run.host ||
        (saved?.status !== "running" && !(saved?.status === "stopped" && run.status === "stopped"))
      )
        return Effect.succeed(doc);
    }

    return updateFeedback(doc, itemId, feedbackId, (entry) => {
      const base = {
        ...entry,
        run: keepingSuggestion(entry.run, run),
        waiting: undefined,
        model: undefined,
        effort: undefined,
      };

      return run.status === "running" && entry.run?.id !== run.id
        ? { ...base, context: withoutAfter(entry.context) }
        : base;
    });
  });

const byStart = Order.mapInput(Order.String, (run: AgentRun) => run.startedAt);

/** How many runs on the item in a row failed just before now, which the next failure adds to. */
export const failedBefore = (doc: ItemDoc): number => {
  const runs = Array.getSomes(doc.feedback.map((entry) => Option.fromUndefinedOr(entry.run)));

  return Array.match(runs, {
    onEmpty: () => 0,
    onNonEmpty: (some) => {
      const latest = Array.max(some, byStart);

      return latest.status === "failed" ? (latest.failedInARow ?? 1) : 0;
    },
  });
};

export const adoptionRefusal = Effect.fnUntraced(function* (itemId: string, feedbackId: string) {
  const item = yield* getItem(itemId).pipe(Effect.option);

  if (Option.isNone(item)) return Option.none<CutfacError>();
  const feedback = item.value.doc.feedback.find((entry) => entry.id === feedbackId);
  const creative = feedback?.creative;

  if (creative?.adopt === undefined) return Option.none<CutfacError>();

  return yield* checkAdoption(item.value, creative).pipe(
    Effect.match({
      onFailure: (error) => Option.some<CutfacError>(error),
      onSuccess: () => Option.none<CutfacError>(),
    }),
  );
});

const refuseWaiting = Effect.fnUntraced(function* (
  item: Item,
  waiting: Waiting,
  error: CutfacError,
) {
  const at = yield* nowIso;
  const runId = yield* newUuid;
  const pick = waitingPick(waiting);

  yield* setRun(item.id, waiting.id, {
    id: runId,
    host: process.pid,
    owned: false,
    ...pick,
    status: "failed",
    error: error.message,
    startedAt: at,
    finishedAt: at,
    failedInARow: failedBefore(item.doc) + 1,
  });
});

/** The first waiting request that can run; stale adoptions are failed out of the line. */
export const nextQueued = Effect.fn("agentRun.nextQueued")(function* (itemId: string) {
  const skipped = new Set<string>();

  while (true) {
    const item = yield* getItem(itemId).pipe(
      Effect.tapError((error) => Effect.logWarning("Could not read the waiting line", error)),
      Effect.orElseSucceed(() => undefined),
    );

    if (item === undefined) return Option.none<RunInput>();

    const first = waitingLine(item.doc)[0];

    if (first === undefined || skipped.has(first.id)) return Option.none<RunInput>();
    skipped.add(first.id);
    const creative = first.creative;

    if (creative?.adopt !== undefined) {
      const refused = yield* checkAdoption(item, creative).pipe(
        Effect.match({
          onFailure: (error) => Option.some<CutfacError>(error),
          onSuccess: () => Option.none<CutfacError>(),
        }),
      );

      if (Option.isSome(refused)) {
        yield* refuseWaiting(item, first, refused.value).pipe(Effect.ignore({ log: true }));
        continue;
      }
    }

    return Option.some<RunInput>({
      itemId,
      feedbackId: first.id,
      ...waitingPick(first),
    });
  }
});

/** The request on the item waiting longest for the board's agent. */
export const nextWaiting = (input: RunInput) => nextQueued(input.itemId);
