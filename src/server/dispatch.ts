import { Effect, Option } from "effect";

import { RunRegistry } from "../core/agentRun.ts";
import { EditMaterial } from "../core/editMaterial.ts";
import { acceptEdit, steerEdit } from "../core/edits.ts";
import { leftLine, waitingLine } from "../core/editWaiting.ts";
import { findFeedback, getItem } from "../core/items.ts";
import { which } from "../core/process.ts";
import type {
  AgentChoice,
  AgentName,
  AgentPick,
  Delivery,
  FeedbackInput,
  ModelSettings,
} from "../core/schema.ts";
import { trustProblem } from "../core/workspaceTrust.ts";

interface Dispatch {
  readonly sent: AgentChoice;
  readonly steered?: true;
  readonly warnings: ReadonlyArray<string>;
}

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

  if (via === "queue") {
    const accepted = yield* acceptEdit(id, input);
    yield* material.prepare(id, accepted.feedback.id, accepted.live);

    return { requested: accepted, dispatched: { sent: "queue", warnings: [] } satisfies Dispatch };
  }

  const active = yield* runs.active(id);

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
      return {
        requested: steered.value,
        dispatched: { sent: via, steered: true, warnings: [] } satisfies Dispatch,
      };
    }
  }

  const pick: AgentPick = { agent: via, ...settings };

  const busy =
    Option.isSome(yield* runs.active(id)) || waitingLine((yield* getItem(id)).doc).length > 0;

  const problem = yield* cannotStart(via);

  if (Option.isSome(problem)) {
    const accepted = yield* acceptEdit(id, input);
    yield* material.prepare(id, accepted.feedback.id, accepted.live);
    const dispatched = queuedInstead(problem.value);

    return {
      requested: accepted,
      dispatched: {
        ...dispatched,
        warnings: [...missed, ...dispatched.warnings],
      } satisfies Dispatch,
    };
  }

  const accepted = yield* acceptEdit(id, input, pick);
  yield* material.prepare(id, accepted.feedback.id, accepted.live);

  if (busy) {
    return {
      requested: accepted,
      dispatched: { sent: via, warnings: missed } satisfies Dispatch,
    };
  }

  const started = yield* runs.start({ itemId: id, feedbackId: accepted.feedback.id, ...pick }).pipe(
    Effect.as(true),
    Effect.catchTag("Conflict", () => Effect.succeed(false)),
  );

  if (!started) {
    return {
      requested: accepted,
      dispatched: {
        sent: via,
        warnings: [...missed, RUN_TOOK_ITEM],
      } satisfies Dispatch,
    };
  }

  // The run's first save takes the request out of the line; this answer shows it out already.
  const item = leftLine(accepted.item, accepted.feedback.id);
  const feedback = yield* findFeedback(item, accepted.feedback.id);

  return {
    requested: { ...accepted, item, feedback },
    dispatched: { sent: via, warnings: missed } satisfies Dispatch,
  };
});
