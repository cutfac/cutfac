import { Effect, Option } from "effect";

import { RunRegistry } from "../core/agentRun.ts";
import { requestEdit, steerEdit } from "../core/edits.ts";
import { waitingLine } from "../core/editWaiting.ts";
import { getItem } from "../core/items.ts";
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

/** Why `agent` can't start in this workspace now, if it can't. */
const cannotStart = Effect.fnUntraced(function* (agent: AgentName) {
  if (Option.isNone(yield* which(agent))) return Option.some(`${agent} CLI not found on PATH`);

  return Option.fromUndefinedOr(yield* trustProblem(agent));
});

/** Start the agent on a recorded request, or leave it queued when the agent cannot start. */
const dispatch = Effect.fnUntraced(function* (itemId: string, feedbackId: string, pick: AgentPick) {
  const runs = yield* RunRegistry;
  const problem = yield* cannotStart(pick.agent);

  if (Option.isSome(problem)) return queuedInstead(problem.value);

  return yield* runs.start({ itemId, feedbackId, ...pick }).pipe(
    Effect.as<Dispatch>({ sent: pick.agent, warnings: [] }),
    Effect.catchTag("Conflict", (error) => Effect.succeed(queuedInstead(error.message))),
  );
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

  if (via === "queue") {
    const queued: Dispatch = { sent: "queue", warnings: [] };

    return { requested: yield* requestEdit(id, input), dispatched: queued };
  }

  const active = yield* runs.active(id);

  if (
    input.creative === undefined &&
    input.storyboard === undefined &&
    delivery === "steer" &&
    via !== "opencode" &&
    Option.isSome(active) &&
    active.value.input.agent === via &&
    (settings.model === undefined || settings.model === active.value.input.model)
  ) {
    const { input: run, steer } = active.value;
    const dispatched: Dispatch = { sent: via, steered: true, warnings: [] };

    return { requested: yield* steerEdit(id, run.feedbackId, input, steer), dispatched };
  }

  const pick: AgentPick = { agent: via, ...settings };
  const busy = Option.isSome(active) || waitingLine((yield* getItem(id)).doc).length > 0;

  if (!busy) {
    const requested = yield* requestEdit(id, input);

    return { requested, dispatched: yield* dispatch(id, requested.feedback.id, pick) };
  }

  const problem = yield* cannotStart(via);

  if (Option.isSome(problem)) {
    return {
      requested: yield* requestEdit(id, input),
      dispatched: queuedInstead(problem.value),
    };
  }

  const waiting: Dispatch = { sent: via, warnings: [] };

  return { requested: yield* requestEdit(id, input, pick), dispatched: waiting };
});
