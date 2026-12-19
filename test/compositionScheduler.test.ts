import { expect } from "bun:test";

import { Deferred, Effect, Fiber } from "effect";

import { CACHE, materialize } from "../src/core/compositionScheduler.ts";
import { Workspace } from "../src/core/workspace.ts";
import { it } from "./compositionTimingSupport.ts";

it.live("abandoning the only subscriber cancels the encoder and releases its key for a retry", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const dir = `${CACHE}/.client`;
    yield* ws.safeDirectory(dir);
    const began = yield* Deferred.make<void>();
    const stopped = yield* Deferred.make<void>();

    const active = yield* Effect.forkChild(
      materialize("shot.mp4", dir, "export", () =>
        Deferred.succeed(began, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
        ),
      ),
    );

    yield* Deferred.await(began);
    yield* Fiber.interrupt(active);
    expect(yield* Deferred.isDone(stopped)).toBeTrue();
    yield* materialize("shot.mp4", dir, "selection", (file) => ws.writeText(file, "Latest"));
    expect(yield* ws.readText(`${dir}/shot.mp4`)).toBe("Latest");
  }),
);
