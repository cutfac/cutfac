import { Deferred, Effect, type Fiber, type Semaphore } from "effect";

import type { RunEvent } from "./agentParse.ts";
import type { Answer, Approval, Ask } from "./approval.ts";
import { Conflict } from "./errors.ts";
import type { Emit, Steer } from "./runRegistry.ts";

/** A request a run waits on, and where its answer goes. */
interface Pending {
  readonly approval: Approval;
  readonly answer: Deferred.Deferred<Answer>;
}

/** A run; it holds its key until it reports how it ended. */
export interface LiveRun<I> {
  readonly input: I;
  readonly ready: Deferred.Deferred<Steer>;
  fiber: Fiber.Fiber<void> | undefined;
  ended: RunEvent["type"] | undefined;
  /** The requests it waits on an answer to, by the agent's id for them. */
  readonly pending: Map<string, Pending>;
  /** Held by a stop while it records the run, and by the run while it records its end. */
  readonly ending: Semaphore.Semaphore;
  /** It holds `ending` to record its end, so the end event it reports doesn't wait on it. */
  settling: boolean;
  /** A stop or the registry closing recorded it, so it ends as stopped whatever it was about to. */
  halted: boolean;
}

/**
 * Put requests to whoever watches `run`. A request is on the board from the moment it is pending
 * until it is settled, however that happens: an answer, the agent taking it back, or a stop.
 */
export const askVia =
  (emit: Emit, run: LiveRun<unknown>, changed: Effect.Effect<void>): Ask =>
  (approval) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const { id } = approval;
        const answer = yield* Deferred.make<Answer>();
        const pending: Pending = { approval, answer };
        run.pending.set(id, pending);
        yield* emit({ type: "approval", ...approval });
        yield* changed;

        return yield* restore(Deferred.await(answer)).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              if (run.pending.get(id) === pending) run.pending.delete(id);

              return Effect.andThen(emit({ type: "approval-settled", id }), changed);
            }),
          ),
        );
      }),
    );

/**
 * Send the board's message to `run`: as the answer to the question it asks, or to its agent once
 * the agent takes messages. False once the run reported its end.
 */
export const steerVia =
  (emit: Emit, run: LiveRun<unknown>): Steer =>
  (id, text, images) =>
    Effect.gen(function* () {
      if (run.ended !== undefined) return false;

      for (const { approval, answer: reply } of run.pending.values()) {
        if (approval.kind !== "question" || (yield* Deferred.isDone(reply))) continue;

        const questions = approval.questions ?? [];
        const first = questions[0];

        if (first === undefined) continue;

        if (questions.some((question) => question.secret)) {
          return yield* new Conflict({
            message: "Use the private field to answer this question",
          });
        }

        return yield* Deferred.succeed(reply, { answers: { [first.id]: [text] } });
      }

      const deliver = yield* Deferred.await(run.ready).pipe(
        Effect.timeoutOrElse({
          duration: "15 seconds",
          orElse: () =>
            Effect.fail(new Conflict({ message: "The agent is still starting. Try again." })),
        }),
      );

      return yield* deliver(id, text, images);
    }).pipe(Effect.tap((accepted) => (accepted ? emit({ type: "follow-up", id }) : Effect.void)));
