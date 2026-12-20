import { Context, Deferred, Effect, Layer, Ref, Stream } from "effect";
import { Sse } from "effect/encoding";
import { HttpServerResponse } from "effect/http";

const PING_EVERY = "25 seconds";

/** How long stopping waits for open event streams to close before the server tears down. */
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

export const eventStream = <E>(events: Stream.Stream<Uint8Array, E>) =>
  HttpServerResponse.stream(
    Stream.unwrap(
      Effect.map(ServerShutdown, (shutdown) =>
        shutdown.hold(Stream.merge(events, keepAlive).pipe(Stream.interruptWhen(shutdown.signal))),
      ),
    ),
    {
      contentType: "text/event-stream",
      headers: { "cache-control": "no-cache" },
    },
  );
