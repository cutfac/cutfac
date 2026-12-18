// @effect-diagnostics strictEffectProvide:off
import { describe, expect } from "bun:test";

import { Deferred, Effect, Fiber, Option, Ref, Stream } from "effect";
import { TestClock } from "effect/testing";

import { type RunEvent } from "../src/core/agentParse.ts";
import { type RunInput, editRuns } from "../src/core/agentRun.ts";
import { Conflict } from "../src/core/errors.ts";
import { type RunSpec, type Runner, type Runs, makeRunRegistry } from "../src/core/runRegistry.ts";
import { eventually, it } from "./effect.ts";
import { warnings } from "./support.ts";

const itemRuns = <R>(runner: Runner<RunInput, R>): RunSpec<RunInput, R> => {
  const { key, subject, busy } = editRuns(runner);

  return { key, subject, busy, runner };
};

const idle = (isRunning: Effect.Effect<boolean>) =>
  eventually(Effect.map(isRunning, (running) => !running));

const heldRunner =
  (started: Deferred.Deferred<void>, finish: Deferred.Deferred<void>): Runner<RunInput, never> =>
  (run, emit) =>
    Effect.gen(function* () {
      yield* emit({ type: "start", subject: run.feedbackId, agent: run.agent });
      yield* emit({ type: "text", text: "working" });
      yield* Deferred.succeed(started, undefined);
      yield* Deferred.await(finish);
      yield* emit({ type: "done", reply: "ok" });
    });

/** A run that fails as an agent turning it down does, for the first request only. */
const failsFirst: Runner<RunInput, never> = (run, emit) =>
  Effect.andThen(
    emit({ type: "start", subject: run.feedbackId, agent: "codex" }),
    run.feedbackId === "f1"
      ? emit({ type: "error", error: "Not logged in", signedOut: true })
      : emit({ type: "done", reply: "ok" }),
  );

describe("run registry", () => {
  const input = { itemId: "item", feedbackId: "f1", agent: "claude" } as const;

  it.effect("logs a failed run with its agent and error, and nothing for one that finished", () =>
    Effect.gen(function* () {
      const logged = yield* warnings;

      yield* Effect.gen(function* () {
        const registry = yield* makeRunRegistry(itemRuns(failsFirst));

        yield* registry.start(input);
        yield* idle(registry.isRunning("item"));
        yield* registry.start({ ...input, feedbackId: "f2" });
        yield* idle(registry.isRunning("item"));
      }).pipe(Effect.provide(logged.layer));

      expect(yield* logged.lines).toEqual(["codex run failed: Not logged in"]);
    }),
  );

  it.effect("replays a run to late subscribers and allows one run per item", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const registry = yield* makeRunRegistry(itemRuns(heldRunner(started, finish)));

      yield* registry.start(input);
      const conflict = yield* Effect.flip(registry.start({ ...input, feedbackId: "f2" }));
      yield* Deferred.await(started);

      const subscription = yield* registry.subscribe("item");

      const collecting = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(subscription.events, 3)),
      );

      yield* Deferred.succeed(finish, undefined);
      const events = yield* Fiber.join(collecting);
      yield* idle(registry.isRunning("item"));

      const expected: RunEvent[] = [
        { type: "start", subject: "f1", agent: "claude" },
        { type: "text", text: "working" },
        { type: "done", reply: "ok" },
      ];

      expect(conflict).toBeInstanceOf(Conflict);
      expect(Option.getOrUndefined(subscription.subject)).toBe("f1");
      expect(events).toEqual(expected);
    }),
  );

  it.effect("stop interrupts the run and reports it", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const registry = yield* makeRunRegistry(itemRuns(heldRunner(started, finish)));

      yield* registry.start(input);
      yield* Deferred.await(started);

      const subscription = yield* registry.subscribe("item");

      const collecting = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(subscription.events, 3)),
      );

      const stopped = yield* registry.stop("item");
      const events = yield* Fiber.join(collecting);
      const running = yield* registry.isRunning("item");
      const again = yield* registry.stop("item");

      expect(stopped).toBe(true);
      expect(events.map((event) => event.type)).toEqual(["start", "text", "stopped"]);
      expect(running).toBe(false);
      expect(again).toBe(false);
    }),
  );

  it.effect("runs the stopping hook before interrupting the run", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const order = yield* Ref.make<ReadonlyArray<string>>([]);

      const runner: Runner<RunInput, never> = (run, emit) =>
        Effect.gen(function* () {
          yield* emit({ type: "start", subject: run.feedbackId, agent: run.agent });
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(finish);
          yield* emit({ type: "done", reply: "ok" });
        }).pipe(Effect.onInterrupt(() => Ref.update(order, (all) => [...all, "interrupt"])));

      const registry = yield* makeRunRegistry({
        ...itemRuns(runner),
        stopping: () => Ref.update(order, (all) => [...all, "stopping"]).pipe(Effect.asVoid),
      });

      yield* registry.start(input);
      yield* Deferred.await(started);
      const stopped = yield* registry.stop("item");

      expect(stopped).toBe(true);
      expect(yield* Ref.get(order)).toEqual(["stopping", "interrupt"]);
    }),
  );

  it.effect("a run cannot report its end while its stopping hook is running", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const tryingDone = yield* Deferred.make<void>();
      const inStopping = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const order = yield* Ref.make<ReadonlyArray<string>>([]);

      const runner: Runner<RunInput, never> = (run, emit) =>
        Effect.gen(function* () {
          yield* emit({ type: "start", subject: run.feedbackId, agent: run.agent });
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(finish);
          yield* Deferred.succeed(tryingDone, undefined);
          yield* Effect.uninterruptible(
            Effect.andThen(
              emit({ type: "done", reply: "ok" }),
              Ref.update(order, (all) => [...all, "done"]),
            ),
          );
        });

      const registry = yield* makeRunRegistry({
        ...itemRuns(runner),
        stopping: () =>
          Effect.gen(function* () {
            yield* Ref.update(order, (all) => [...all, "stopping-start"]);
            yield* Deferred.succeed(inStopping, undefined);
            yield* Deferred.await(release);
            yield* Ref.update(order, (all) => [...all, "stopping-end"]);
          }),
      });

      yield* registry.start(input);
      yield* Deferred.await(started);
      const stopping = yield* Effect.forkChild(registry.stop("item"));
      yield* Deferred.await(inStopping);
      yield* Deferred.succeed(finish, undefined);
      yield* Deferred.await(tryingDone);
      yield* Effect.yieldNow;
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(stopping);

      const events = yield* Ref.get(order);
      const end = events.indexOf("stopping-end");
      const done = events.indexOf("done");

      expect(end).toBeGreaterThan(-1);
      expect(done).toBeGreaterThan(end);
    }),
  );

  it.effect("closing the registry stops live runs as shutdown before interrupting them", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const order = yield* Ref.make<ReadonlyArray<string>>([]);

      yield* Effect.scoped(
        Effect.gen(function* () {
          const runner: Runner<RunInput, never> = (run, emit) =>
            Effect.gen(function* () {
              yield* emit({ type: "start", subject: run.feedbackId, agent: run.agent });
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(finish);
              yield* emit({ type: "done", reply: "ok" });
            }).pipe(Effect.onInterrupt(() => Ref.update(order, (all) => [...all, "interrupt"])));

          const registry = yield* makeRunRegistry({
            ...itemRuns(runner),
            stopping: (_run, reason) =>
              Ref.update(order, (all) => [...all, `stopping-${reason}`]).pipe(Effect.asVoid),
          });

          yield* registry.start(input);
          yield* Deferred.await(started);
        }),
      );

      expect(yield* Ref.get(order)).toEqual(["stopping-shutdown", "interrupt"]);
    }),
  );

  it.effect("refuses to start a new run once the registry begins closing", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const shutdownEntered = yield* Deferred.make<void>();
      const releaseShutdown = yield* Deferred.make<void>();
      const registryReady = yield* Deferred.make<Runs<RunInput>>();
      const close = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      const startedKeys = yield* Ref.make<ReadonlyArray<string>>([]);

      const runner: Runner<RunInput, never> = (run, emit) =>
        Effect.gen(function* () {
          yield* Ref.update(startedKeys, (all) => [...all, run.itemId]);
          yield* emit({ type: "start", subject: run.feedbackId, agent: run.agent });
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(finish);
        });

      yield* Effect.forkChild(
        Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const registry = yield* makeRunRegistry({
                ...itemRuns(runner),
                stopping: (_run, reason) =>
                  reason === "shutdown"
                    ? Effect.gen(function* () {
                        yield* Deferred.succeed(shutdownEntered, undefined);
                        yield* Deferred.await(releaseShutdown);
                      })
                    : Effect.void,
              });

              yield* Deferred.succeed(registryReady, registry);
              yield* Deferred.await(close);
            }),
          );
          yield* Deferred.succeed(closed, undefined);
        }),
      );

      const registry = yield* Deferred.await(registryReady);
      yield* registry.start(input);
      yield* Deferred.await(started);

      yield* Deferred.succeed(close, undefined);
      yield* Deferred.await(shutdownEntered);

      const refusing = yield* Effect.forkChild(
        Effect.match(registry.start({ ...input, itemId: "other" }), {
          onFailure: (error) => error,
          onSuccess: () => undefined,
        }),
      );

      yield* Deferred.succeed(releaseShutdown, undefined);

      const outcome = yield* Fiber.join(refusing);
      yield* Deferred.await(closed);

      expect(outcome).toBeInstanceOf(Conflict);
      expect(yield* Ref.get(startedKeys)).toEqual(["item"]);
    }),
  );

  it.effect("does not start the next waiting run once the registry begins closing", () =>
    Effect.gen(function* () {
      const done = yield* Deferred.make<void>();
      const nextCalls = yield* Ref.make(0);
      const waitingInput: RunInput = { ...input, feedbackId: "waiting" };
      const waiting = yield* Ref.make<Option.Option<RunInput>>(Option.some(waitingInput));
      const startedIds = yield* Ref.make<ReadonlyArray<string>>([]);
      const registryReady = yield* Deferred.make<Runs<RunInput>>();
      const close = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();

      const runner: Runner<RunInput, never> = (run, emit) =>
        Effect.gen(function* () {
          yield* Ref.update(startedIds, (all) => [...all, run.feedbackId]);
          yield* emit({ type: "start", subject: run.feedbackId, agent: run.agent });
          yield* emit({ type: "done", reply: "ok" });
          yield* Deferred.succeed(done, undefined);
          yield* Effect.exit(Effect.never);
        });

      yield* Effect.forkChild(
        Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const registry = yield* makeRunRegistry({
                ...itemRuns(runner),
                next: () =>
                  Effect.gen(function* () {
                    yield* Ref.update(nextCalls, (count) => count + 1);

                    return yield* Ref.get(waiting);
                  }),
              });

              yield* Deferred.succeed(registryReady, registry);
              yield* Deferred.await(close);
            }),
          );
          yield* Deferred.succeed(closed, undefined);
        }),
      );

      const registry = yield* Deferred.await(registryReady);
      yield* registry.start(input);
      yield* Deferred.await(done);

      yield* Deferred.succeed(close, undefined);
      yield* Deferred.await(closed);

      expect(yield* Ref.get(nextCalls)).toBe(0);
      expect(Option.isSome(yield* Ref.get(waiting))).toBe(true);
      expect(yield* Ref.get(startedIds)).toEqual(["f1"]);

      const afterClose = yield* Effect.match(registry.start({ ...input, itemId: "other" }), {
        onFailure: (error) => error,
        onSuccess: () => undefined,
      });

      expect(afterClose).toBeInstanceOf(Conflict);
    }),
  );

  it.effect("a run frees its item once it reports its end, and its late events are dropped", () =>
    Effect.gen(function* () {
      const ended = yield* Deferred.make<void>();
      const linger = yield* Deferred.make<void>();
      const lateSent = yield* Deferred.make<void>();

      const registry = yield* makeRunRegistry(
        itemRuns((run, emit) =>
          Effect.gen(function* () {
            yield* emit({ type: "start", subject: run.feedbackId, agent: run.agent });
            yield* emit({ type: "done", reply: run.feedbackId });

            if (run.feedbackId !== "f1") return;

            yield* Deferred.succeed(ended, undefined);
            yield* Deferred.await(linger);
            yield* emit({ type: "text", text: "late" });
            yield* Deferred.succeed(lateSent, undefined);
          }),
        ),
      );

      const subscription = yield* registry.subscribe("item");

      const collecting = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(subscription.events, 6)),
      );

      yield* registry.start(input);
      yield* Deferred.await(ended);
      const running = yield* registry.isRunning("item");
      const stopped = yield* registry.stop("item");
      yield* registry.start({ ...input, feedbackId: "f2" });
      yield* Deferred.succeed(linger, undefined);
      yield* Deferred.await(lateSent);
      yield* idle(registry.isRunning("item"));
      yield* registry.start({ ...input, feedbackId: "f3" });
      const events = yield* Fiber.join(collecting);

      expect(running).toBe(false);
      expect(stopped).toBe(false);
      expect(events.map((event) => [event.type, "subject" in event ? event.subject : ""])).toEqual([
        ["start", "f1"],
        ["done", ""],
        ["start", "f2"],
        ["done", ""],
        ["start", "f3"],
        ["done", ""],
      ]);
    }),
  );

  it.effect("a stop that lands as the run finishes adds nothing after its end", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();

      const registry = yield* makeRunRegistry(
        itemRuns((run, emit, ask) =>
          Effect.uninterruptible(heldRunner(started, finish)(run, emit, ask)),
        ),
      );

      const subscription = yield* registry.subscribe("item");

      const collecting = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(subscription.events, 4)),
      );

      yield* registry.start(input);
      yield* Deferred.await(started);
      const stopping = yield* Effect.forkChild(registry.stop("item"));
      yield* TestClock.adjust("20 millis");
      yield* Deferred.succeed(finish, undefined);
      yield* Fiber.join(stopping);
      yield* registry.start({ ...input, feedbackId: "f2" });

      const events = yield* Fiber.join(collecting);

      expect(events.map((event) => event.type)).toEqual(["start", "text", "done", "start"]);
    }),
  );

  it.effect("a crashing runner becomes an error event and frees the item", () =>
    Effect.gen(function* () {
      const registry = yield* makeRunRegistry(
        itemRuns(() => Effect.die(new Error("disk on fire"))),
      );

      const subscription = yield* registry.subscribe("item");

      const collecting = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(subscription.events, 1)),
      );

      yield* registry.start(input);
      const events = yield* Fiber.join(collecting);
      yield* idle(registry.isRunning("item"));
      yield* registry.start(input);

      expect(events.map((event) => event.type)).toEqual(["error"]);
      expect(JSON.stringify(events[0])).toContain("disk on fire");
    }),
  );
});
