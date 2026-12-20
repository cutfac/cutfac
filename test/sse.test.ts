import { expect } from "bun:test";

import { Clock, Context, Deferred, Effect, Exit, Layer, Scope, Stream } from "effect";
import { HttpServerResponse } from "effect/http";

import { eventStream, ServerShutdown, sseEvent, withServerShutdown } from "../src/server/sse.ts";
import { it } from "./effect.ts";

class Fixture extends Context.Service<
  Fixture,
  {
    readonly response: HttpServerResponse.HttpServerResponse;
    readonly stop: Effect.Effect<void>;
  }
>()("test/SseFixture") {}

const streamEvents = Stream.tick("5 millis").pipe(Stream.map(() => sseEvent("change", "x")));

const openReader = (body: ReadableStream<Uint8Array>) => {
  const reader = body.getReader();

  return {
    next: () =>
      Effect.promise(() =>
        reader.read().then(
          ({ done }) => (done ? ("done" as const) : ("chunk" as const)),
          (cause: unknown) =>
            `error:${cause instanceof Error ? cause.message : String(cause)}` as const,
        ),
      ),
    drain: (millis: number) =>
      Effect.promise(async () => {
        const read = (async () => {
          while (true) {
            const { done } = await reader.read();

            if (done) return "done" as const;
          }
        })().catch(() => "error" as const);

        return Promise.race([read, Bun.sleep(millis).then(() => "timeout" as const)]);
      }),
  };
};

const withEvents = <E, A>(
  events: Stream.Stream<Uint8Array, E>,
  body: (fixture: {
    readonly response: Response;
    readonly stop: Effect.Effect<void>;
  }) => Effect.Effect<A>,
) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();

    const context = yield* Layer.buildWithScope(
      withServerShutdown(
        Layer.effect(
          Fixture,
          Effect.gen(function* () {
            const shutdown = yield* ServerShutdown;

            return { response: yield* eventStream(events), stop: shutdown.stop };
          }),
        ),
      ),
      scope,
    );

    const fixture = Context.get(context, Fixture);
    const response = HttpServerResponse.toWeb(fixture.response, { context });

    const cleanup = Effect.gen(function* () {
      yield* Effect.promise(
        () =>
          response.body?.cancel().then(
            () => {},
            () => {},
          ) ?? Promise.resolve(),
      );
      yield* Scope.close(scope, Exit.void);
    });

    return yield* body({ response, stop: fixture.stop }).pipe(Effect.ensuring(cleanup));
  });

const timedStop = (stop: Effect.Effect<void>) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;

    yield* stop;

    return (yield* Clock.currentTimeMillis) - started;
  });

it.live("stopping ends a never-read event stream without waiting for a pull", () =>
  withEvents(streamEvents, ({ response, stop }) =>
    Effect.gen(function* () {
      yield* Effect.sleep("50 millis");

      const millis = yield* timedStop(stop);

      expect(millis).toBeLessThan(400);
      expect(yield* openReader(response.body!).drain(500)).toBe("done");
    }),
  ),
);

it.live("stopping ends a paused event stream without waiting for the next pull", () =>
  withEvents(streamEvents, ({ response, stop }) =>
    Effect.gen(function* () {
      const reader = openReader(response.body!);

      expect(yield* reader.next()).toBe("chunk");
      yield* Effect.sleep("50 millis");

      const millis = yield* timedStop(stop);

      expect(millis).toBeLessThan(400);
      expect(yield* reader.drain(500)).toBe("done");
    }),
  ),
);

it.live("a stream that fails still reports its error", () =>
  withEvents(Stream.fail(new Error("stream broke")), ({ response }) =>
    Effect.gen(function* () {
      const reader = openReader(response.body!);

      expect(yield* reader.next()).toBe("error:stream broke");
    }),
  ),
);

it.live("a cancelled consumer finalizes the source stream and stops immediately", () => {
  const finalized = Deferred.makeUnsafe<void>();
  const events = streamEvents.pipe(Stream.ensuring(Deferred.succeed(finalized, undefined)));

  return withEvents(events, ({ response, stop }) =>
    Effect.gen(function* () {
      const reader = response.body!.getReader();

      expect((yield* Effect.promise(() => reader.read())).done).toBe(false);
      yield* Effect.promise(() => reader.cancel());
      expect(Deferred.isDoneUnsafe(finalized)).toBe(true);

      const millis = yield* timedStop(stop);

      expect(millis).toBeLessThan(400);
    }),
  );
});
