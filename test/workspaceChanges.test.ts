// @effect-diagnostics strictEffectProvide:off
import { expect } from "bun:test";
import path from "node:path";

import { BunServices } from "@effect/platform-bun";
import { Data, Deferred, Effect, Fiber, FileSystem, Ref, Stream } from "effect";

import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

it.live(
  "a gated subscriber drains all 600 changes without dropping any",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-changes-" });

      yield* fs.writeFileString(path.join(root, "cutfac.yaml"), "name: Changes\n");

      const paths = Array.from({ length: 600 }, (_, i) => `items/one/f-${i}.txt`);
      const produced = yield* Deferred.make<void>();
      const { Update } = Data.taggedEnum<FileSystem.WatchEvent>();

      const source = Stream.fromIterable(paths.map((entry) => Update({ path: entry }))).pipe(
        Stream.rechunk(1),
        Stream.concat(Stream.fromEffect(Deferred.succeed(produced, undefined)).pipe(Stream.drain)),
      );

      const starts = yield* Ref.make(0);

      const tracked = FileSystem.make({
        ...fs,
        watch: () =>
          Stream.unwrap(
            Effect.as(
              Ref.update(starts, (n) => n + 1),
              source,
            ),
          ),
      });

      yield* Effect.gen(function* () {
        const ws = yield* Workspace;
        const gate = yield* Deferred.make<void>();
        const first = yield* Deferred.make<void>();
        const collected = yield* Ref.make<ReadonlyArray<string>>([]);

        const consumer = yield* Stream.runForEach(ws.changes, (changed) =>
          Effect.gen(function* () {
            const isFirst = yield* Ref.modify(collected, (all) => [
              all.length === 0,
              [...all, changed],
            ]);

            if (isFirst) {
              yield* Deferred.succeed(first, undefined);
              yield* Deferred.await(gate);
            }
          }),
        ).pipe(Effect.forkScoped);

        yield* Effect.all([Deferred.await(first), Deferred.await(produced)], {
          concurrency: 2,
        });
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(consumer);

        expect(yield* Ref.get(collected)).toEqual(paths);
        expect(yield* Ref.get(starts)).toBe(1);
      }).pipe(
        Effect.provide(Workspace.layer(root)),
        Effect.provideService(FileSystem.FileSystem, tracked),
      );
    }),
  30_000,
);
