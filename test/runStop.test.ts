import { describe, expect } from "bun:test";

import { Deferred, Effect, Fiber, Option, Ref, Stream, identity } from "effect";
import { TestClock } from "effect/testing";

import type { RunEvent } from "../src/core/agentParse.ts";
import { type RunInput, editRuns } from "../src/core/agentRun.ts";
import { Conflict } from "../src/core/errors.ts";
import { type RunSpec, type Runner, type Runs, makeRunRegistry } from "../src/core/runRegistry.ts";
import { it } from "./effect.ts";

const input: RunInput = { itemId: "item", feedbackId: "f1", agent: "claude" };

/** Runs keyed by item as the board's edits are, with `stopping` standing in for item.yaml. */
const itemRuns = <R>(
  runner: Runner<RunInput, R>,
  stopping: NonNullable<RunSpec<RunInput, R>["stopping"]>,
): RunSpec<RunInput, R> => {
  const { key, subject, busy } = editRuns(runner);

  return { key, subject, busy, runner, stopping };
};

const ENDS = new Set<RunEvent["type"]>(["done", "stopped", "error"]);

/** The first end the board hears of the item's runs. */
const firstEnd = (registry: Runs<RunInput>) =>
  Effect.flatMap(registry.subscribe("item"), ({ events }) =>
    Effect.forkChild(
      Effect.map(
        Stream.runHead(Stream.filter(events, (event) => ENDS.has(event.type))),
        (end) => Option.getOrUndefined(end)?.type,
      ),
    ),
  );

const working: Runner<RunInput, never> = (run, emit) =>
  Effect.andThen(emit({ type: "start", subject: run.feedbackId, agent: run.agent }), Effect.never);

/** A stopping hook that records `status` once the run was running, then waits for `recorded`. */
const recordingAs =
  (saved: Ref.Ref<string>, recording: Deferred.Deferred<void>, recorded: Deferred.Deferred<void>) =>
  (_input: RunInput, reason: "stop" | "shutdown") =>
    Effect.gen(function* () {
      yield* Ref.update(saved, (status) => (status === "running" ? `stopped-${reason}` : status));
      yield* Deferred.succeed(recording, undefined);
      yield* Deferred.await(recorded);
    });

/** Whether `start` went through within a second, or the Conflict that turned it down. */
const tryStart = (start: Effect.Effect<void, Conflict>) =>
  Effect.match(start.pipe(Effect.timeoutOption("1 second")), {
    onFailure: (error) => error,
    onSuccess: Option.isSome,
  });

describe("stopping a run", () => {
  it.effect("while a stop records its run, other items start and its own stays busy", () =>
    Effect.gen(function* () {
      const recording = yield* Deferred.make<void>();
      const recorded = yield* Deferred.make<void>();

      const registry = yield* makeRunRegistry(
        itemRuns(working, () =>
          Effect.andThen(Deferred.succeed(recording, undefined), Deferred.await(recorded)),
        ),
      );

      yield* registry.start(input);
      const stopping = yield* Effect.forkChild(registry.stop("item"));
      yield* Deferred.await(recording);

      const other = yield* Effect.forkChild(
        tryStart(registry.start({ ...input, itemId: "other" })),
        { startImmediately: true },
      );

      const replacement = yield* Effect.forkChild(
        tryStart(registry.start({ ...input, feedbackId: "f2" })),
        { startImmediately: true },
      );

      yield* TestClock.adjust("1 second");

      const outcomes = {
        other: yield* Fiber.join(other),
        replacement: yield* Fiber.join(replacement),
      };

      yield* Deferred.succeed(recorded, undefined);

      expect(yield* Fiber.join(stopping)).toBe(true);
      expect(outcomes.other).toBe(true);
      expect(outcomes.replacement).toBeInstanceOf(Conflict);
    }),
  );

  it.effect("a stop as soon as the run begins stops it", () =>
    Effect.gen(function* () {
      const began = yield* Deferred.make<void>();

      const registry = yield* makeRunRegistry(
        itemRuns(
          (...args) => Effect.andThen(Deferred.succeed(began, undefined), working(...args)),
          () => Effect.void,
        ),
      );

      const stopping = yield* Effect.forkChild(
        Effect.andThen(Deferred.await(began), registry.stop("item")),
        { startImmediately: true },
      );

      yield* registry.start(input);

      expect({
        stopped: yield* Fiber.join(stopping),
        running: yield* registry.isRunning("item"),
      }).toEqual({ stopped: true, running: false });
    }),
  );

  it.effect("a stop that waits on another item's start leaves the item's next run working", () =>
    Effect.gen(function* () {
      const saving = yield* Deferred.make<void>();
      const publish = yield* Deferred.make<void>();
      const otherBegan = yield* Deferred.make<void>();
      const nextBegan = yield* Deferred.make<void>();

      const runner: Runner<RunInput, never> = (run, emit, ask, ready, settle = identity) => {
        if (run.itemId === "item" && run.feedbackId === "f1") {
          return Effect.andThen(
            emit({ type: "start", subject: run.feedbackId, agent: run.agent }),
            settle(
              Effect.gen(function* () {
                yield* Deferred.succeed(saving, undefined);
                yield* Deferred.await(publish);
                yield* emit({ type: "done", reply: "" });
              }),
            ),
          );
        }

        const began = run.itemId === "other" ? otherBegan : nextBegan;

        return Effect.andThen(
          Deferred.succeed(began, undefined),
          working(run, emit, ask, ready, settle),
        );
      };

      const registry = yield* makeRunRegistry({
        ...itemRuns(runner, () => Effect.void),
        next: (done) =>
          Effect.succeed(
            done.feedbackId === "f1" ? Option.some({ ...done, feedbackId: "f2" }) : Option.none(),
          ),
      });

      yield* registry.start(input);
      yield* Deferred.await(saving);
      // `saving` resumed this fiber inside the run; let the run reach its wait for `publish`.
      yield* Effect.yieldNow;

      // The stop comes while the other item's start holds the registry lock. The first run then
      // reports its end and the line starts the next one before the stop gets the lock.
      const stopping = yield* Effect.forkChild(
        Effect.andThen(Deferred.await(otherBegan), registry.stop("item")),
        { startImmediately: true },
      );

      yield* registry.start({ ...input, itemId: "other" });
      yield* Deferred.succeed(publish, undefined);
      yield* Deferred.await(nextBegan);

      expect({
        stopped: yield* Fiber.join(stopping),
        live: Option.getOrUndefined(yield* registry.active("item"))?.input.feedbackId,
      }).toEqual({ stopped: false, live: "f2" });
    }),
  );

  it.effect("a run that crashes while a stop records it ends as stopped and frees its item", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const crash = yield* Deferred.make<void>();
      const recording = yield* Deferred.make<void>();
      const recorded = yield* Deferred.make<void>();
      const saved = yield* Ref.make("running");

      const crashing: Runner<RunInput, never> = (run, emit) =>
        Effect.gen(function* () {
          yield* emit({ type: "start", subject: run.feedbackId, agent: run.agent });
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(crash);

          return yield* Effect.die(new Error("disk on fire"));
        });

      const registry = yield* makeRunRegistry(
        itemRuns(crashing, recordingAs(saved, recording, recorded)),
      );

      const end = yield* firstEnd(registry);
      yield* registry.start(input);
      yield* Deferred.await(started);
      const stopping = yield* Effect.forkChild(registry.stop("item"));
      yield* Deferred.await(recording);
      yield* Deferred.succeed(crash, undefined);
      yield* Effect.yieldNow;
      yield* Deferred.succeed(recorded, undefined);

      expect({
        stopped: yield* Fiber.join(stopping),
        running: yield* registry.isRunning("item"),
        replaced: yield* tryStart(registry.start({ ...input, feedbackId: "f2" })),
      }).toEqual({ stopped: true, running: false, replaced: true });
      expect({ board: yield* Fiber.join(end), disk: yield* Ref.get(saved) }).toEqual({
        board: "stopped",
        disk: "stopped-stop",
      });
    }),
  );

  it.effect("a run that reaches its last record after a stop recorded it ends as stopped", () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const saved = yield* Ref.make("running");

      // Past the point where a stop can interrupt it, as a run whose agent already answered.
      const runner: Runner<RunInput, never> = (run, emit, _ask, _ready, settle = identity) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            yield* emit({ type: "start", subject: run.feedbackId, agent: run.agent });
            yield* Deferred.succeed(asked, undefined);
            yield* Deferred.await(finish);
            yield* settle(
              Effect.andThen(Ref.set(saved, "done"), emit({ type: "done", reply: "" })),
            );
          }),
        );

      const registry = yield* makeRunRegistry(
        itemRuns(runner, () =>
          Ref.update(saved, (status) => (status === "running" ? "stopped" : status)),
        ),
      );

      const end = yield* firstEnd(registry);
      yield* registry.start(input);
      yield* Deferred.await(asked);
      const stopping = yield* Effect.forkChild(registry.stop("item"), { startImmediately: true });
      yield* Deferred.succeed(finish, undefined);

      expect({
        stopped: yield* Fiber.join(stopping),
        board: yield* Fiber.join(end),
        disk: yield* Ref.get(saved),
      }).toEqual({ stopped: true, board: "stopped", disk: "stopped" });
    }),
  );
});

describe("closing the registry", () => {
  it.effect("wins over a run that comes to its last record while closing records it", () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const settling = yield* Deferred.make<void>();
      const recording = yield* Deferred.make<void>();
      const recorded = yield* Deferred.make<void>();
      const close = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      const saved = yield* Ref.make("running");

      const runner: Runner<RunInput, never> = (run, emit, _ask, _ready, settle = identity) =>
        Effect.gen(function* () {
          yield* emit({ type: "start", subject: run.feedbackId, agent: run.agent });
          yield* Deferred.succeed(asked, undefined);
          yield* Deferred.await(finish);
          yield* Deferred.succeed(settling, undefined);
          yield* settle(Effect.andThen(Ref.set(saved, "done"), emit({ type: "done", reply: "" })));
        });

      yield* Effect.forkChild(
        Effect.andThen(
          Effect.scoped(
            Effect.gen(function* () {
              const registry = yield* makeRunRegistry(
                itemRuns(runner, recordingAs(saved, recording, recorded)),
              );

              yield* registry.start(input);
              yield* Deferred.await(close);
            }),
          ),
          Deferred.succeed(closed, undefined),
        ),
      );

      yield* Deferred.await(asked);
      yield* Deferred.succeed(close, undefined);
      yield* Deferred.await(recording);
      yield* Deferred.succeed(finish, undefined);
      yield* Deferred.await(settling);
      yield* Effect.yieldNow;
      yield* Deferred.succeed(recorded, undefined);
      yield* Deferred.await(closed);

      expect(yield* Ref.get(saved)).toBe("stopped-shutdown");
    }),
  );
});
