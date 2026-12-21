import { Effect, Option } from "effect";

import { RunRegistry } from "../core/agentRun.ts";
import { acceptEdit, skipsMedia, steerEdit } from "../core/editAccept.ts";
import { EditMaterial } from "../core/editMaterial.ts";
import { leftLine, waitingLine, waitingPick } from "../core/editWaiting.ts";
import { hasItemPointers } from "../core/itemPointers.ts";
import type { IfMatch } from "../core/itemRevision.ts";
import { findFeedback, getItem } from "../core/items.ts";
import { which } from "../core/process.ts";
import { feedbackForKey } from "../core/requestKey.ts";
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
  if (Option.isNone(yield* which(agent))) return Option.some(`${agent} CLI not found on PATH`);

  return Option.fromUndefinedOr(yield* trustProblem(agent));
});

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

  const stored = yield* getItem(id);
  const item = running === undefined ? stored : leftLine(stored, seen.id);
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
  const existing = feedbackForKey(item, input.requestKey);

  const followUp =
    Option.isNone(existing) && input.requestKey !== undefined
      ? item.doc.feedback.find((entry) =>
          entry.followUps?.some((message) => message.requestKey === input.requestKey),
        )
      : undefined;

  if (Option.isSome(existing) || followUp !== undefined) {
    const seen = Option.isSome(existing) ? existing.value : followUp;

    if (seen !== undefined) return yield* resent(id, seen, followUp !== undefined);
  }

  const authorizeOnce = yield* Effect.cached(authorize);

  const accept = Effect.fnUntraced(function* (pick?: AgentPick) {
    const target = via === "queue" && skipsMedia(input) ? item : id;
    const accepted = yield* acceptEdit(target, input, pick, authorizeOnce, ifMatch);

    if (accepted.duplicate !== true)
      yield* material.prepare(id, accepted.feedback.id, accepted.live);

    return accepted;
  });

  if (via === "queue") {
    const accepted = yield* accept();

    if (accepted.duplicate === true) return yield* resent(id, accepted.feedback);

    return receipt(accepted, { sent: "queue", warnings: [] });
  }

  const steerTarget =
    input.creative === undefined &&
    input.storyboard === undefined &&
    input.shot === undefined &&
    input.canvas === undefined &&
    !hasItemPointers(input) &&
    delivery === "steer" &&
    via !== "opencode" &&
    Option.isSome(active) &&
    active.value.input.agent === via &&
    (settings.model === undefined || settings.model === active.value.input.model)
      ? active.value
      : undefined;

  const missed: ReadonlyArray<string> = steerTarget === undefined ? [] : [MISSED_STEER];

  if (steerTarget !== undefined) {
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

    if (accepted.duplicate === true) return yield* resent(id, accepted.feedback);

    const dispatched = queuedInstead(problem.value);

    return receipt(accepted, {
      ...dispatched,
      warnings: [...missed, ...dispatched.warnings],
    });
  }

  const accepted = yield* accept(pick);

  if (accepted.duplicate === true) return yield* resent(id, accepted.feedback);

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

  // The run's first save takes the request out of the line; this answer shows it out already,
  // with the revision of what this send saved (leftLine).
  const left = leftLine(accepted.item, accepted.feedback.id);
  const feedback = yield* findFeedback(left, accepted.feedback.id);

  return receipt({ ...accepted, item: left, feedback }, { sent: via, warnings: missed });
});
