// @effect-diagnostics strictEffectProvide:off
import { BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";

import { mutateItem } from "../../src/core/items.ts";
import { Workspace } from "../../src/core/workspace.ts";

const [root = "", id = "", prefix = "", count = "0"] = Bun.argv.slice(2);

const program = Effect.gen(function* () {
  for (let i = 0; i < Number(count); i++) {
    const line = `${prefix}-${i}`;

    yield* mutateItem(id, (doc) =>
      Effect.gen(function* () {
        yield* Effect.sleep("2 millis");

        return { ...doc, notes: doc.notes === undefined ? line : `${doc.notes}\n${line}` };
      }),
    );
  }
});

const layer = Workspace.layer(root).pipe(Layer.provideMerge(BunServices.layer), Layer.orDie);

await Effect.runPromise(program.pipe(Effect.provide(layer)));
