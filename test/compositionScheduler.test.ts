import { expect, test } from "bun:test";

import { Deferred, Effect, Fiber, Ref } from "effect";

import { pinSource, withTemporaryPins } from "../src/core/compositionRevision.ts";
import {
  CACHE,
  limits,
  materialize,
  materializeGpu,
  schedulerLimits,
} from "../src/core/compositionScheduler.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const inspect = () => Effect.succeed("h264");

test("scheduler limits scale with core count and fall back to minimums for invalid counts", () => {
  for (const [counts, picture, sound] of [
    [[1, 4, 6, 0, -4, Number.NaN, Number.POSITIVE_INFINITY], 2, 1],
    [[8], 2, 2],
    [[10], 3, 2],
    [[12, 14], 4, 2],
    [[16], 5, 2],
    [[18, 32], 6, 2],
  ] as const) {
    for (const cores of counts) {
      expect(schedulerLimits(cores)).toEqual({ picture, sound, gpu: 1 });
    }
  }
});

const checkLane = Effect.fn("checkLane")(function* ({
  ext,
  limit,
}: {
  ext: string;
  limit: number;
}) {
  const ws = yield* Workspace;
  const dir = `${CACHE}/.client`;
  yield* ws.safeDirectory(dir);
  const names = Array.from({ length: limit + 1 }, (_, i) => `clip-${i}${ext}`);
  const counts = yield* Ref.make({ active: 0, peak: 0, entered: 0 });
  const full = yield* Deferred.make<void>();
  const nextStarted = yield* Deferred.make<void>();
  const first = yield* Deferred.make<void>();
  const remaining = yield* Effect.forEach(names.slice(1), () => Deferred.make<void>());
  const gates = [first, ...remaining];

  const tasks = yield* Effect.forkChild(
    Effect.forEach(
      names,
      (name) =>
        materialize(name, dir, "export", (file) =>
          Effect.gen(function* () {
            const { entered: index } = yield* Ref.getAndUpdate(
              counts,
              ({ active, peak, entered }) => ({
                active: active + 1,
                peak: Math.max(peak, active + 1),
                entered: entered + 1,
              }),
            );

            const gate = gates[index];

            if (index === limit - 1) yield* Deferred.succeed(full, undefined);

            if (index === limit) yield* Deferred.succeed(nextStarted, undefined);

            if (gate !== undefined) yield* Deferred.await(gate);

            yield* ws.writeText(file, name);
            yield* Ref.update(counts, (state) => ({ ...state, active: state.active - 1 }));
          }),
        ),
      { concurrency: "unbounded" },
    ),
  );

  yield* Deferred.await(full);
  expect((yield* Ref.get(counts)).active).toBe(limit);
  yield* Deferred.succeed(first, undefined);
  yield* Deferred.await(nextStarted);
  expect((yield* Ref.get(counts)).active).toBe(limit);
  yield* Effect.forEach(remaining, (gate) => Deferred.succeed(gate, undefined));
  yield* Fiber.join(tasks);
  expect((yield* Ref.get(counts)).peak).toBe(limit);

  for (const name of names) {
    expect(yield* ws.readText(`${dir}/${name}`)).toBe(name);
  }
});

it.live("materialize fills each media lane and queues excess work until a slot opens", () =>
  Effect.gen(function* () {
    yield* checkLane({ ext: ".mp4", limit: limits.picture });
    yield* checkLane({ ext: ".m4a", limit: limits.sound });
  }),
);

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
