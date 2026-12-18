import { Effect, type ManagedRuntime } from "effect";

export const shutDown = <R, ER, E>(
  runtime: ManagedRuntime.ManagedRuntime<R, ER>,
  save: Effect.Effect<void, E, R>,
) =>
  Effect.exit(save).pipe(
    // ManagedRuntime registers a running fiber at its first yield. Disposing earlier interrupts the quit itself.
    Effect.andThen(Effect.yieldNow),
    Effect.andThen(runtime.disposeEffect),
  );
