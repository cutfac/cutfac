import { Effect, Option, Predicate, Schedule } from "effect";

import { RunRegistry } from "../core/agentRun.ts";
import { acceptEdit, skipsMedia, steerEdit } from "../core/editAccept.ts";
import { EditMaterial } from "../core/editMaterial.ts";
import { waitingLine, waitingPick } from "../core/editWaiting.ts";
import { Conflict } from "../core/errors.ts";
import { hasItemPointers } from "../core/itemPointers.ts";
import { checkOwner, type IfMatch, ownerOf } from "../core/itemRevision.ts";
import { findFeedback, getItem } from "../core/items.ts";
import { which } from "../core/process.ts";
import { storedRequestForKey } from "../core/requestKey.ts";
import { agentBinary, isAcpAgent } from "../core/schema.ts";
import type {
  AgentChoice,
  AgentName,
  AgentPick,
  Delivery,
  Feedback,
  FeedbackInput,
  ModelSettings,
} from "../core/schema.ts";
import { trustProblem } from "../core/workspaceTrust.ts";

interface Dispatch {
  readonly sent: AgentChoice;
  readonly steered?: true;
  readonly duplicate?: true;
  readonly warnings: ReadonlyArray<string>;
}

const receipt = <R>(requested: R, dispatched: Dispatch) => ({ requested, dispatched });

const queuedInstead = (reason: string): Dispatch => ({
  sent: "queue",
  warnings: [`${reason}; the request is queued instead`],
});

const MISSED_STEER =
  "The agent finished before your message reached it, so it went as a new request.";

const RUN_TOOK_ITEM = "Another run took this item first; the request is waiting in line.";

/** Why `agent` can't start in this workspace now, if it can't. */
const cannotStart = Effect.fnUntraced(function* (agent: AgentName) {
  const binary = agentBinary(agent);

  if (Option.isNone(yield* which(binary))) return Option.some(`${binary} CLI not found on PATH`);

  return Option.fromUndefinedOr(yield* trustProblem(agent));
});

// The run's first save, not dispatch, takes it out of the line. Give that save a brief head
// start, but never block a receipt on a busy film lock or change the document we actually read.
const afterStart = (id: string, feedbackId: string) =>
  getItem(id).pipe(
    Effect.repeat({
      while: (item) =>
        item.doc.feedback.some((entry) => entry.id === feedbackId && entry.waiting !== undefined),
      schedule: Schedule.spaced("20 millis"),
      times: 5,
    }),
  );

// beginEdit takes the prompt snapshot before the agent can accept a steer. Don't put the
// follow-up in that prompt as well as delivering it live.
const promptTaken = (id: string, feedbackId: string) =>
  Effect.flatMap(getItem(id), (item) => findFeedback(item, feedbackId)).pipe(
    Effect.repeat({
      until: (entry) =>
        entry.waiting === undefined &&
        (entry.run?.status !== "running" ||
          entry.baseline !== undefined ||
          entry.context?.before !== undefined ||
          entry.context?.beforeRevision !== undefined),
      schedule: Schedule.spaced("50 millis"),
    }),
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () =>
        Effect.fail(new Conflict({ message: "The agent is still starting. Try again." })),
    }),
  );

/**
 * Answer a request the board sent before as its first send did, after doing what that send left
 * undone: making its material, and starting it when it waits first in line with nothing running.
 */
const resent = Effect.fnUntraced(function* (id: string, seen: Feedback, steered: boolean = false) {
  const runs = yield* RunRegistry;
  const material = yield* EditMaterial;
  const open = !steered && seen.status === "open";

  if (open && seen.context?.preparing === true) yield* material.prepare(id, seen.id);

  if (open && Option.isNone(yield* runs.active(id))) {
    const first = waitingLine((yield* getItem(id)).doc)[0];

    if (first?.id === seen.id && Option.isNone(yield* cannotStart(first.waiting)))
      yield* runs
        .start({ itemId: id, feedbackId: first.id, ...waitingPick(first) })
        .pipe(Effect.catchTag("Conflict", () => Effect.void));
  }

  const live = yield* runs.active(id);

  const running =
    Option.isSome(live) && live.value.input.feedbackId === seen.id
      ? live.value.input.agent
      : undefined;

  const item = running === undefined ? yield* getItem(id) : yield* afterStart(id, seen.id);
  const feedback = yield* findFeedback(item, seen.id);

  return receipt(
    { item, feedback, warnings: [] },
    {
      sent: running ?? feedback.run?.agent ?? feedback.waiting ?? "queue",
      ...(steered && { steered: true as const }),
      duplicate: true,
      warnings: [],
    },
  );
});

/**
 * Only the active agent can take a message mid-run, and not one that attaches videos. Separate
 * requests keep their place in line. `authorize` runs at most once, when a new request is found
 * valid, before any of it is saved or steered. A request sent before is answered as its first send
 * was before `ifMatch` is looked at, since that send's own writes changed the item.
 */
export const sendEdit = Effect.fnUntraced(function* <E = never, R = never>(
  id: string,
  input: FeedbackInput,
  via: AgentChoice,
  settings: ModelSettings,
  delivery: Delivery = "queue",
  authorize: Effect.Effect<void, E, R> = Effect.void,
  ifMatch?: IfMatch,
) {
  const runs = yield* RunRegistry;
  const material = yield* EditMaterial;
  const active = yield* runs.active(id);
  const item = yield* getItem(id);
  const existing = storedRequestForKey(item, input.requestKey);

  if (Option.isSome(existing))
    return yield* resent(id, existing.value.feedback, existing.value.steered);

  const authorizeOnce = yield* Effect.cached(authorize);

  const steerTarget =
    input.creative === undefined &&
    input.storyboard === undefined &&
    input.shot === undefined &&
    input.canvas === undefined &&
    !hasItemPointers(input) &&
    delivery === "steer" &&
    via !== "queue" &&
    !isAcpAgent(via) &&
    Option.isSome(active) &&
    active.value.input.agent === via &&
    (settings.model === undefined || settings.model === active.value.input.model)
      ? active.value
      : undefined;

  const accept = Effect.fnUntraced(function* (pick?: AgentPick) {
    const target = via === "queue" && skipsMedia(input) ? item : id;

    const accepted = yield* acceptEdit(target, input, pick, authorizeOnce, ifMatch).pipe(
      Effect.catchIf(
        (error) => steerTarget !== undefined && Predicate.isTagged(error, "StaleRevision"),
        () =>
          Effect.fail(
            new Conflict({
              message:
                "The agent missed the follow-up and the video changed. Check the conversation before sending again.",
            }),
          ),
      ),
    );

    if (accepted.duplicate !== true)
      yield* material.prepare(id, accepted.feedback.id, accepted.live);

    return accepted;
  });

  if (via === "queue") {
    const accepted = yield* accept();

    if (accepted.duplicate === true)
      return yield* resent(id, accepted.feedback, accepted.steered === true);

    return receipt(accepted, { sent: "queue", warnings: [] });
  }

  const missed: ReadonlyArray<string> = steerTarget === undefined ? [] : [MISSED_STEER];

  if (steerTarget !== undefined) {
    yield* checkOwner(ifMatch, ownerOf(item));
    yield* promptTaken(id, steerTarget.input.feedbackId);

    const steered = yield* steerEdit(
      id,
      steerTarget.input.feedbackId,
      input,
      steerTarget.steer,
      authorizeOnce,
      ifMatch,
    );

    if (Option.isSome(steered)) {
      return receipt(steered.value, { sent: via, steered: true, warnings: [] });
    }
  }

  const pick: AgentPick = { agent: via, ...settings };

  const busy =
    Option.isSome(yield* runs.active(id)) || waitingLine((yield* getItem(id)).doc).length > 0;

  const problem = yield* cannotStart(via);

  if (Option.isSome(problem)) {
    const accepted = yield* accept();

    if (accepted.duplicate === true)
      return yield* resent(id, accepted.feedback, accepted.steered === true);

    const dispatched = queuedInstead(problem.value);

    return receipt(accepted, {
      ...dispatched,
      warnings: [...missed, ...dispatched.warnings],
    });
  }

  const accepted = yield* accept(pick);

  if (accepted.duplicate === true)
    return yield* resent(id, accepted.feedback, accepted.steered === true);

  if (busy) {
    return receipt(accepted, { sent: via, warnings: missed });
  }

  const started = yield* runs.start({ itemId: id, feedbackId: accepted.feedback.id, ...pick }).pipe(
    Effect.as(true),
    Effect.catchTag("Conflict", () => Effect.succeed(false)),
  );

  if (!started) {
    return receipt(accepted, {
      sent: via,
      warnings: [...missed, RUN_TOOK_ITEM],
    });
  }

  const saved = yield* afterStart(id, accepted.feedback.id);
  const feedback = yield* findFeedback(saved, accepted.feedback.id);

  return receipt({ ...accepted, item: saved, feedback }, { sent: via, warnings: missed });
});
