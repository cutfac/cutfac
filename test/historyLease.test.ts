// @effect-diagnostics strictEffectProvide:off
import { expect } from "bun:test";
import path from "node:path";

import { BunServices } from "@effect/platform-bun";
import { Deferred, Effect, Fiber, FileSystem, Ref } from "effect";

import { mutateHistory } from "../src/core/historyStore.ts";
import { createItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

it.live("a second process waits for the history another holds", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-history-" });
    yield* fs.writeFileString(path.join(root, "cutfac.yaml"), "name: History\n");
    const board = Workspace.layer(root);
    const agent = Workspace.layer(root);
    const item = yield* createItem({ title: "Shared" }).pipe(Effect.provide(board));
    const held = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const entered = yield* Ref.make(false);

    const holding = yield* Effect.forkScoped(
      mutateHistory(item, () =>
        Effect.andThen(Deferred.succeed(held, undefined), Deferred.await(release)),
      ).pipe(Effect.provide(board)),
    );

    yield* Deferred.await(held);

    const waiting = yield* Effect.forkScoped(
      mutateHistory(item, () => Ref.set(entered, true)).pipe(Effect.provide(agent)),
    );

    yield* Effect.sleep("300 millis");
    expect(yield* Ref.get(entered)).toBe(false);

    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(holding);
    yield* Fiber.join(waiting);
    expect(yield* Ref.get(entered)).toBe(true);
  }),
);
