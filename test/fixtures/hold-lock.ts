// @effect-diagnostics strictEffectProvide:off
import { BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";

import { acquireLock } from "../../src/core/fileLock.ts";
import { Workspace } from "../../src/core/workspace.ts";

const [root = "", rel = ""] = Bun.argv.slice(2);

const program = Effect.scoped(
  Effect.gen(function* () {
    yield* acquireLock(rel, { staleMs: 50 });
    yield* Effect.sync(() => console.log("ready"));
    yield* Effect.sleep("1 minute");
  }),
);

const layer = Workspace.layer(root).pipe(Layer.provideMerge(BunServices.layer), Layer.orDie);

await Effect.runPromise(program.pipe(Effect.provide(layer)));
