// @effect-diagnostics strictEffectProvide:off
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Cause, Console, Effect, Option, Schema } from "effect";

import { saveFilm } from "../src/core/compositionStore.ts";
import { createItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure, ParityError } from "./render-parity-error.ts";
import { prepareDesktop } from "./webgpu-desktop-prepare.ts";
import { film, seed } from "./webgpu-milestone4-fixture.ts";
import { id } from "./webgpu-milestone5-fixture.ts";
import { verifyMedia } from "./webgpu-milestone5-media.ts";

const main = Effect.gen(function* () {
  const usage = failure("Usage: bun tools/webgpu-milestone5-verify.ts [--dev]");

  const mode = yield* Schema.decodeUnknownEffect(Schema.Literals(["", "--dev"]))(
    Bun.argv[2] ?? "",
  ).pipe(Effect.mapError(() => usage));

  if (Bun.argv.length !== (mode ? 3 : 2)) return yield* usage;
  const { workspace, start } = yield* prepareDesktop(5, mode);
  yield* Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ id, title: "MCP GPU verification" });
    yield* ws.safeDirectory(".check");
    yield* ws.safeDirectory(".claude");
    yield* ws.writeText(
      ".claude/settings.json",
      JSON.stringify({ permissions: { allow: ["Read"] } }),
    );
    yield* seed(item.dir);
    yield* saveFilm(item, film, undefined);
    yield* Console.log("Checking local board edits and stdio MCP in hidden Electron…");

    if ((yield* start) !== 0) return yield* failure("Isolated desktop verification failed");
    yield* verifyMedia(item.dir);
  }).pipe(Effect.provide(Workspace.layer(workspace)));
  yield* Console.log("WebGPU milestone 5: PASS");
});

BunRuntime.runMain(
  main.pipe(
    Effect.scoped,
    Effect.provide(BunServices.layer),
    Effect.tapCause((cause) => {
      const error = Cause.findErrorOption(cause);

      return Console.error(
        Option.isSome(error) && error.value instanceof ParityError
          ? error.value.message
          : "Isolated GPU verification could not complete",
      );
    }),
  ),
  { disableErrorReporting: true },
);
