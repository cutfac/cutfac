import { describe, expect } from "bun:test";

import { Deferred, Effect, Fiber, Queue, Ref, Stream } from "effect";

import { MAX_PENDING, changeFeed, changeHub } from "../src/core/changeFeed.ts";
import { ANY_CHANGE } from "../src/core/workspace.ts";
import { it } from "./effect.ts";

describe("the change feed", () => {
  it.effect("subscribers independently filter one shared source before delivery", () =>
    Effect.gen(function* () {
      const starts = yield* Ref.make(0);
      const gate = yield* Deferred.make<void>();

      const source = Stream.fromEffect(
        Effect.andThen(
          Ref.update(starts, (n) => n + 1),
          Deferred.await(gate),
        ),
      ).pipe(Stream.drain, Stream.concat(Stream.make(".cutfac/renders/clip.json", "items/clip")));

      const hub = yield* changeHub(source, yield* Effect.scope, { anyChange: ANY_CHANGE });

      const collect = (matches: (path: string) => boolean) =>
        Effect.forkScoped(Stream.runCollect(hub.subscribe(matches)), { startImmediately: true });

      const files = yield* collect((path) => !path.startsWith("."));
      const renders = yield* collect((path) => path.startsWith(".cutfac/renders/"));
      yield* Deferred.succeed(gate, undefined);
      expect(yield* Fiber.join(files)).toEqual(["items/clip"]);
      expect(yield* Fiber.join(renders)).toEqual([".cutfac/renders/clip.json"]);
      expect(yield* Ref.get(starts)).toBe(1);
    }),
  );

  it.effect("overflow sends ANY_CHANGE once, then normal paths again", () =>
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const paths = Array.from({ length: MAX_PENDING + 2 }, (_, i) => `items/one/f-${i}.txt`);
      const produced = yield* Deferred.make<void>();
      const blocked = yield* Deferred.make<void>();
      const overflowed = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      const later = yield* Deferred.make<void>();
      const collected = yield* Ref.make<ReadonlyArray<string>>([]);
      const more = yield* Queue.unbounded<string>();

      const source = Stream.fromIterable(paths).pipe(
        Stream.concat(Stream.fromEffect(Deferred.succeed(produced, undefined)).pipe(Stream.drain)),
        Stream.concat(Stream.fromQueue(more)),
      );

      const feed = yield* changeFeed(source, scope, { anyChange: ANY_CHANGE });

      yield* Effect.forkScoped(
        Stream.runForEach(feed, (path) =>
          Effect.gen(function* () {
            const first = yield* Ref.modify(collected, (all) => [all.length === 0, [...all, path]]);

            if (path === ANY_CHANGE) yield* Deferred.succeed(overflowed, undefined);

            if (path === "items/two/later.txt") yield* Deferred.succeed(later, undefined);

            if (first) {
              yield* Deferred.succeed(blocked, undefined);
              yield* Deferred.await(gate);
            }
          }),
        ),
      );

      yield* Effect.all([Deferred.await(produced), Deferred.await(blocked)], {
        concurrency: 2,
      });
      yield* Deferred.succeed(gate, undefined);
      yield* Deferred.await(overflowed);

      yield* Queue.offer(more, "items/two/after.txt");
      yield* Queue.offer(more, "items/two/later.txt");
      yield* Deferred.await(later);

      const all = yield* Ref.get(collected);
      const at = all.indexOf(ANY_CHANGE);

      expect(all.filter((path) => path === ANY_CHANGE)).toHaveLength(1);
      expect(all.slice(at + 1, at + 3)).toEqual(["items/two/after.txt", "items/two/later.txt"]);
    }),
  );
});
