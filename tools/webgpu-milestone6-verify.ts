// @effect-diagnostics strictEffectProvide:off
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Cause, Console, Effect, Option, Schema } from "effect";

import { afterFrames, Composition, totalFrames } from "../src/core/composition.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { createItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure, ParityError } from "./render-parity-error.ts";
import { prepareDesktop } from "./webgpu-desktop-prepare.ts";
import { film, itemId, partial, seed } from "./webgpu-milestone6-fixture.ts";
import { seedMatrix } from "./webgpu-milestone6-matrix.ts";
import { verifyOutput } from "./webgpu-milestone6-media.ts";

const Mode = Schema.Literals(["", "--baseline", "--preview"]);

const verify = Effect.fn("milestone6.verify")(function* (
  start: Effect.Success<ReturnType<typeof prepareDesktop>>["start"],
  mode: typeof Mode.Type,
) {
  const ws = yield* Workspace;
  const item = yield* createItem({ id: itemId, title: "Metal UHD 06" });
  yield* ws.safeDirectory(".check");
  const truth = yield* seed(item.dir);

  if (mode !== "--baseline") yield* seedMatrix(item.dir);

  yield* ws.writeText(
    ".check/truth.json",
    yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.Finite)))(truth),
  );
  yield* saveFilm(item, film, undefined);
  yield* Console.log(
    `Checking hidden UHD ${mode.slice(2) || "preview + full and partial exports"}…`,
  );

  const code = yield* start;

  if (code !== 0) return yield* failure(`Isolated desktop exited ${code}`);

  if (mode === "--baseline")
    return yield* Console.log("WebGPU milestone 6 baseline: diagnostic only");

  if (mode === "--preview") return yield* Console.log("WebGPU milestone 6 preview: PASS");

  const current = yield* liveComposition(item);

  if (
    Option.isNone(current) ||
    !current.value.published ||
    !Schema.toEquivalence(Composition)(current.value.film, film)
  )
    return yield* failure("Expected the restored film and published master");

  const full = { from: 0, until: afterFrames(0, totalFrames(film)) };
  const range = `${current.value.revision}-${partial.from}-${partial.until}.mp4`;
  yield* verifyOutput(`${item.dir}/${film.output}`, full, truth);
  yield* verifyOutput(`${item.dir}/review/ranges/${range}`, partial, truth);
  yield* Console.log("WebGPU milestone 6: PASS");
});

const main = Effect.gen(function* () {
  const usage = failure("Usage: bun tools/webgpu-milestone6-verify.ts [--baseline | --preview]");

  const mode = yield* Schema.decodeUnknownEffect(Mode)(Bun.argv[2] ?? "").pipe(
    Effect.mapError(() => usage),
  );

  if (Bun.argv.length !== (mode ? 3 : 2)) return yield* usage;

  const { workspace, start } = yield* prepareDesktop(6, mode);
  yield* verify(start, mode).pipe(Effect.provide(Workspace.layer(workspace)));
});

BunRuntime.runMain(
  main.pipe(
    Effect.scoped,
    Effect.provide(BunServices.layer),
    Effect.tapCause((cause) => {
      const error = Cause.findErrorOption(cause);

      const reason =
        Option.isSome(error) && error.value instanceof ParityError
          ? error.value.message.slice(0, 400).replace(/[^\x20-\x7e]/gu, " ")
          : "Fixture preparation, desktop execution or output verification failed";

      return Console.error(`FAIL: ${reason}`);
    }),
  ),
  { disableErrorReporting: true },
);
