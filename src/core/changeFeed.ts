import { Effect, Option, Queue, Ref, type Scope, Stream } from "effect";

export const MAX_PENDING = 4096;

interface Pending {
  readonly paths: Set<string>;
  any: boolean;
}

interface Subscriber {
  readonly matches?: ((path: string) => boolean) | undefined;
  readonly pending: Pending;
  readonly wake: Queue.Queue<void>;
}

export interface ChangeFeedOptions {
  /** Delivered once when a subscriber's pending set overflows, meaning anything may have changed. */
  readonly anyChange: string;
}

export interface ChangeHub {
  readonly subscribe: (matches?: (path: string) => boolean) => Stream.Stream<string>;
}

export const changeHub = Effect.fnUntraced(function* (
  source: Stream.Stream<string>,
  scope: Scope.Scope,
  options: ChangeFeedOptions,
) {
  const { anyChange } = options;
  const subscribers = new Set<Subscriber>();
  const started = yield* Ref.make(false);
  const ended = yield* Ref.make(false);

  const wake = (subscriber: Subscriber) =>
    Effect.sync(() => {
      Queue.offerUnsafe(subscriber.wake, undefined);
    });

  // Pending state is mutated only inside synchronous Effect.sync sections, never across a yield.
  const publish = (path: string) =>
    Effect.sync(() => {
      for (const subscriber of subscribers) {
        if (subscriber.matches?.(path) === false) continue;
        const pending = subscriber.pending;

        if (pending.any || pending.paths.has(path)) continue;

        if (pending.paths.size >= MAX_PENDING) {
          pending.paths.clear();
          pending.any = true;
        } else {
          pending.paths.add(path);
        }

        Queue.offerUnsafe(subscriber.wake, undefined);
      }
    });

  const finish = Effect.gen(function* () {
    yield* Ref.set(ended, true);
    yield* Effect.forEach([...subscribers], wake, { discard: true });
  });

  const runSource = source.pipe(Stream.runForEach(publish), Effect.ensuring(finish));

  const ensureStarted = Effect.gen(function* () {
    if (yield* Ref.modify(started, (value) => [value, true])) return;
    yield* Effect.forkIn(runSource, scope, { startImmediately: true });
  });

  const register = Effect.fnUntraced(function* (matches?: (path: string) => boolean) {
    const subscriber: Subscriber = {
      matches,
      pending: { paths: new Set(), any: false },
      wake: yield* Queue.sliding<void>(1),
    };

    yield* Effect.sync(() => {
      subscribers.add(subscriber);
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        subscribers.delete(subscriber);
        Queue.shutdownUnsafe(subscriber.wake);
      }),
    );
    yield* ensureStarted;

    return subscriber;
  });

  const pop = (subscriber: Subscriber) =>
    Effect.sync<Option.Option<string>>(() => {
      const pending = subscriber.pending;

      if (pending.any) {
        pending.any = false;

        return Option.some(anyChange);
      }

      const first = pending.paths.values().next();

      if (first.done === true) return Option.none<string>();

      pending.paths.delete(first.value);

      return Option.some(first.value);
    });

  const next = (subscriber: Subscriber) =>
    Effect.gen(function* () {
      for (;;) {
        const path = yield* pop(subscriber);

        if (Option.isSome(path)) return [path.value, undefined] as const;
        const stopped = yield* Ref.get(ended);

        if (stopped) return undefined;
        yield* Queue.take(subscriber.wake);
      }
    });

  const hub: ChangeHub = {
    subscribe: (matches) =>
      Stream.unwrap(
        Effect.map(register(matches), (subscriber) =>
          Stream.unfold(undefined, () => next(subscriber)),
        ),
      ),
  };

  return hub;
});

export const changeFeed = (
  source: Stream.Stream<string>,
  scope: Scope.Scope,
  options: ChangeFeedOptions,
) => Effect.map(changeHub(source, scope, options), (hub) => hub.subscribe());
