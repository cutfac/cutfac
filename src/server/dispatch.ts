import { Effect, Option } from "effect";

import { RunRegistry } from "../core/agentRun.ts";
import { EditMaterial } from "../core/editMaterial.ts";
import { acceptEdit, steerEdit } from "../core/edits.ts";
import { leftLine, waitingLine } from "../core/editWaiting.ts";
import { findFeedback, getItem, type Item } from "../core/items.ts";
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
 * Only the active agent can take a message mid-run. Separate requests keep their place in line.
 */
export const sendEdit = Effect.fnUntraced(function* (
  id: string,
  input: FeedbackInput,
  via: AgentChoice,
  settings: ModelSettings,
  delivery: Delivery = "queue",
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

  const liveAgent = (seen: Feedback) =>
    Option.isSome(active) && active.value.input.feedbackId === seen.id
      ? active.value.input.agent
      : undefined;

  const duplicateReceipt = (current: Item, seen: Feedback, steered = false) => {
    const dispatched: Dispatch = {
      sent: seen.run?.agent ?? seen.waiting ?? liveAgent(seen) ?? "queue",
      ...(steered && { steered: true as const }),
      duplicate: true,
      warnings: [],
    };

    return receipt({ item: current, feedback: seen, warnings: [] }, dispatched);
  };

  if (Option.isSome(existing) || followUp !== undefined) {
    const seen = Option.isSome(existing) ? existing.value : followUp;

    if (seen !== undefined) return duplicateReceipt(item, seen, followUp !== undefined);
  }

  const accept = Effect.fnUntraced(function* (pick?: AgentPick) {
    const accepted = yield* acceptEdit(id, input, pick);

    if (accepted.duplicate !== true)
      yield* material.prepare(id, accepted.feedback.id, accepted.live);

    return accepted;
  });

  if (via === "queue") {
    const accepted = yield* accept();

    if (accepted.duplicate === true) return duplicateReceipt(accepted.item, accepted.feedback);

    return receipt(accepted, { sent: "queue", warnings: [] });
  }

  const steerTarget =
    input.creative === undefined &&
    input.storyboard === undefined &&
    input.shot === undefined &&
    input.canvas === undefined &&
    delivery === "steer" &&
    via !== "opencode" &&
    Option.isSome(active) &&
    active.value.input.agent === via &&
    (settings.model === undefined || settings.model === active.value.input.model)
      ? active.value
      : undefined;

  const missed: ReadonlyArray<string> = steerTarget === undefined ? [] : [MISSED_STEER];

  if (steerTarget !== undefined) {
    const steered = yield* steerEdit(id, steerTarget.input.feedbackId, input, steerTarget.steer);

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

    if (accepted.duplicate === true) return duplicateReceipt(accepted.item, accepted.feedback);

    const dispatched = queuedInstead(problem.value);

    return receipt(accepted, {
      ...dispatched,
      warnings: [...missed, ...dispatched.warnings],
    });
  }

  const accepted = yield* accept(pick);

  if (accepted.duplicate === true) return duplicateReceipt(accepted.item, accepted.feedback);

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

  // The run's first save takes the request out of the line; this answer shows it out already.
  const left = leftLine(accepted.item, accepted.feedback.id);
  const feedback = yield* findFeedback(left, accepted.feedback.id);

  return receipt({ ...accepted, item: left, feedback }, { sent: via, warnings: missed });
});
