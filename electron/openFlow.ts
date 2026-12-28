import { Effect, Exit, Option, Ref } from "effect";

export interface OpenFlow<W, S, E> {
  readonly currentWindow: Effect.Effect<Option.Option<W>>;
  readonly active: Effect.Effect<Option.Option<S>>;
  readonly serve: Effect.Effect<Option.Option<S>, E>;
  readonly page: Effect.Effect<string>;
  readonly prepareWindow: Effect.Effect<W, E>;
  readonly discardWindow: (window: W) => Effect.Effect<void>;
  readonly stopServer: Effect.Effect<void>;
  readonly save: Effect.Effect<void, E>;
  readonly show: (window: W, served: S, hash: string) => Effect.Effect<void, E>;
}

export const coordinateOpen = <W, S, E>(flow: OpenFlow<W, S, E>): Effect.Effect<boolean, E> =>
  Effect.gen(function* () {
    const current = yield* flow.currentWindow;
    const previous = yield* flow.active;
    const created = yield* Ref.make(Option.none<W>());
    const startedServer = yield* Ref.make(false);

    const serveStep = flow.serve.pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit) && Option.isSome(exit.value)
          ? Ref.set(startedServer, Option.isNone(previous) || previous.value !== exit.value.value)
          : Effect.void,
      ),
    );

    const prepareStep = Option.isSome(current)
      ? Effect.succeed(current.value)
      : flow.prepareWindow.pipe(
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) ? Ref.set(created, Option.some(exit.value)) : Effect.void,
          ),
        );

    const cleanup = Effect.gen(function* () {
      const made = yield* Ref.get(created);

      if (Option.isSome(made)) yield* flow.discardWindow(made.value);

      if (yield* Ref.get(startedServer)) yield* flow.stopServer;
    });

    const [served, window, hash] = yield* Effect.all([serveStep, prepareStep, flow.page], {
      concurrency: 3,
    }).pipe(
      Effect.tap(([server]) => (Option.isSome(server) ? flow.save : Effect.void)),
      Effect.onExit((exit) =>
        Exit.isFailure(exit) || Option.isNone(exit.value[0]) ? cleanup : Effect.void,
      ),
    );

    if (Option.isNone(served)) return false;

    yield* flow.show(window, served.value, hash);

    return true;
  });
