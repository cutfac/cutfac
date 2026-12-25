import { expect } from "bun:test";

import { Deferred, Effect, Fiber } from "effect";

import { pinSource, withTemporaryPins } from "../src/core/compositionRevision.ts";
import { CACHE, materialize, materializeGpu } from "../src/core/compositionScheduler.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const inspect = () => Effect.succeed("h264");

it.live("a shared GPU export can read a cancelled still's private source, then releases it", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = { dir: "items/film" };
    const src = "image.png";
    const name = "frame.mp4";
    const started = yield* Deferred.make<string>();
    const read = yield* Deferred.make<void>();
    yield* ws.writeText(`${item.dir}/${src}`, "original");
    const stamp = yield* ws.identity(`${item.dir}/${src}`);

    const still = yield* Effect.gen(function* () {
      const pin = yield* pinSource(item, src, stamp);
      const source = ws.rel(pin.path);
      yield* materializeGpu(
        name,
        "still",
        "selection",
        (file) =>
          Deferred.succeed(started, source).pipe(
            Effect.andThen(Deferred.await(read)),
            Effect.andThen(ws.copy(source, file)),
          ),
        inspect,
      );
    }).pipe(withTemporaryPins, Effect.scoped, Effect.forkChild);

    const source = yield* Deferred.await(started);

    const subscriber = yield* Effect.forkChild(
      materializeGpu(name, "export", "export", () => Effect.die("duplicate render"), inspect),
      { startImmediately: true },
    );

    yield* Fiber.interrupt(still);
    yield* Deferred.succeed(read, undefined);
    yield* Fiber.join(subscriber);
    expect(yield* ws.readText(`export/${name}`)).toBe("original");
    expect(yield* ws.exists(source)).toBeFalse();
  }),
);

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
