import { Cause, Context, Deferred, Effect, Exit, Fiber, Latch, Layer, Ref, Stream } from "effect";
import { Sse } from "effect/encoding";
import { HttpServerResponse } from "effect/http";

const PING_EVERY = "25 seconds";

/** Hard cap on waiting for open event streams to finish before the server tears down anyway. */
const SHUTDOWN_WAIT = "500 millis";

const encoder = new TextEncoder();

export const sseEvent = (event: string, data: string) =>
  encoder.encode(Sse.encoder.write(Sse.Event.make({ event, id: undefined, data })));

/** A ping now and then, so proxies and the browser keep an idle stream open. */
const keepAlive = Stream.map(Stream.tick(PING_EVERY), () => sseEvent("ping", ""));

interface Shutdown {
  /** Resolves when the server stops, ending open event streams normally. */
  readonly signal: Effect.Effect<void>;
  /** Counts a stream as open until it ends, ending it with the signal. */
  readonly hold: <A, E, R>(stream: Stream.Stream<A, E, R>) => Stream.Stream<A, E, R>;
  /** Ends open streams and waits briefly for them to close. */
  readonly stop: Effect.Effect<void>;
}

/** Without a server layer, as in route tests, streams never stop and stopping waits for none. */
export const ServerShutdown = Context.Reference<Shutdown>("cutfac/ServerShutdown", {
  defaultValue: () => ({
    signal: Effect.never,
    hold: (stream) => stream,
    stop: Effect.void,
  }),
});

const newShutdown = Effect.fn("ServerShutdown.make")(function* () {
  const stopped = yield* Deferred.make<void>();
  const drained = yield* Deferred.make<void>();
  const state = yield* Ref.make({ stopping: false, open: 0 });

  const release = Effect.gen(function* () {
    const empty = yield* Ref.modify(state, ({ stopping, open }) => {
      const left = open - 1;

      return [stopping && left === 0, { stopping, open: left }];
    });

    if (empty) yield* Deferred.succeed(drained, undefined);
  });

  const hold = <A, E, R>(stream: Stream.Stream<A, E, R>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const counted = yield* Ref.modify(state, ({ stopping, open }) =>
          stopping ? [false, { stopping, open }] : [true, { stopping, open: open + 1 }],
        );

        return counted ? stream.pipe(Stream.ensuring(release)) : stream;
      }),
    );

  const stop = Effect.gen(function* () {
    const open = yield* Ref.modify(state, (current) => [
      current.open,
      { stopping: true, open: current.open },
    ]);

    if (open === 0) yield* Deferred.succeed(drained, undefined);
    yield* Deferred.succeed(stopped, undefined);
    yield* Deferred.await(drained).pipe(Effect.timeoutOption(SHUTDOWN_WAIT));
  });

  return { signal: Deferred.await(stopped), hold, stop };
});

/**
 * Provides the shutdown signal to `serve` and ends its open event streams before its layers close.
 * The finalizer is registered after `serve` builds, so it runs before the server's own finalizers
 * and response fibers can still finish their streams normally.
 */
export const withServerShutdown = <A, E, R>(serve: Layer.Layer<A, E, R>) =>
  Layer.unwrap(
    Effect.map(newShutdown(), (shutdown) =>
      serve.pipe(
        Layer.provide(Layer.succeed(ServerShutdown, shutdown)),
        Layer.tap(() => Effect.addFinalizer(() => shutdown.stop)),
      ),
    ),
  );

const setUnsafe = <A>(ref: Ref.Ref<A>, value: A) => {
  Effect.runSync(Ref.set(ref, value));
};

/**
 * Bridges an event stream to a web stream the server can end on shutdown even while the client
 * is not pulling: the response's readable stream closes on the shutdown signal, and the Effect
 * stream is interrupted directly instead of waiting for the next pull to observe the signal.
 */
const eventBody = <E>(
  events: Stream.Stream<Uint8Array, E>,
  context: Context.Context<never>,
  shutdown: Shutdown,
): ReadableStream<Uint8Array> => {
  const latch = Latch.makeUnsafe(false);
  const pullWaiter = Ref.makeUnsafe<Deferred.Deferred<void> | undefined>(undefined);
  const active = Ref.makeUnsafe(true);
  const bodyFiber = Ref.makeUnsafe<Fiber.Fiber<void, never> | undefined>(undefined);

  const finish = (
    controller: ReadableStreamDefaultController<Uint8Array>,
    exit: Exit.Exit<void, E>,
  ) =>
    Effect.gen(function* () {
      const wasActive = yield* Ref.getAndSet(active, false);

      if (!wasActive) return;

      yield* Effect.sync(() => {
        if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
          controller.error(Cause.squash(exit.cause));
        } else {
          controller.close();
        }
      });

      const waiting = yield* Ref.getAndSet(pullWaiter, undefined);

      if (waiting !== undefined) yield* Deferred.succeed(waiting, undefined);
    });

  const body = (controller: ReadableStreamDefaultController<Uint8Array>) =>
    Effect.gen(function* () {
      const source = shutdown.hold(Stream.merge(events, keepAlive));

      const running = yield* Effect.forkChild(
        Stream.runForEachArray(source, (chunk) =>
          latch.whenOpen(
            Effect.gen(function* () {
              latch.closeUnsafe();
              yield* Effect.sync(() => {
                if (!Ref.getUnsafe(active)) return;

                for (const bytes of chunk) controller.enqueue(bytes);
              });
              const waiting = yield* Ref.getAndSet(pullWaiter, undefined);

              if (waiting !== undefined) yield* Deferred.succeed(waiting, undefined);
            }),
          ),
        ),
      );

      const winner = yield* Effect.race(
        Fiber.await(running).pipe(Effect.map((exit) => ({ ended: true as const, exit }))),
        shutdown.signal.pipe(Effect.as({ ended: false as const })),
      );

      if (!winner.ended) {
        const stopped = running.pollUnsafe();

        if (stopped !== undefined) {
          yield* finish(controller, stopped);

          return;
        }

        yield* finish(controller, Exit.void);
        yield* Fiber.interrupt(running);

        return;
      }

      yield* finish(controller, winner.exit);
    });

  return new ReadableStream({
    start(controller) {
      const fiber = Effect.runForkWith(context)(body(controller));

      setUnsafe(bodyFiber, fiber);
    },
    pull() {
      if (!Ref.getUnsafe(active)) return;

      const waiter = Deferred.makeUnsafe<void>();

      setUnsafe(pullWaiter, waiter);
      latch.openUnsafe();

      return Effect.runPromise(Deferred.await(waiter));
    },
    cancel() {
      setUnsafe(active, false);
      const waiting = Ref.getUnsafe(pullWaiter);

      if (waiting !== undefined) {
        setUnsafe(pullWaiter, undefined);
        Deferred.doneUnsafe(waiting, Effect.void);
      }

      const fiber = Ref.getUnsafe(bodyFiber);

      return fiber === undefined ? undefined : Effect.runPromise(Fiber.interrupt(fiber));
    },
  });
};

export const eventStream = <E>(events: Stream.Stream<Uint8Array, E>) =>
  Effect.gen(function* () {
    const shutdown = yield* ServerShutdown;
    const context = yield* Effect.context<never>();

    // A raw body does not keep the request scope open; SSE must not rely on request-scoped resources.
    return HttpServerResponse.raw(eventBody(events, context, shutdown), {
      contentType: "text/event-stream",
      headers: { "cache-control": "no-cache" },
    });
  });
