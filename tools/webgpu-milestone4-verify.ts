// @effect-diagnostics strictEffectProvide:off
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, Schema } from "effect";

import { sources, type Composition } from "../src/core/composition.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { createItem, type Item } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure } from "./render-parity-error.ts";
import { prepareDesktop } from "./webgpu-desktop-prepare.ts";
import {
  audioOnly,
  edited,
  film,
  partial,
  replaceModel,
  seed,
  variants,
} from "./webgpu-milestone4-fixture.ts";
import { largeFilm, seedLarge, verifyLarge } from "./webgpu-milestone4-large.ts";
import { verifyIncremental } from "./webgpu-milestone4-media.ts";
import { Scenarios, scenariosFile } from "./webgpu-milestone4-scenarios.ts";

const Mode = Schema.Literals(["", "--dev", "--large"]);

const save = Effect.fn("milestone4.save")(function* (item: Item, composition: Composition) {
  const revision = yield* saveFilm(item, composition, undefined);

  return { id: item.id, dir: item.dir, revision };
});

const stage = Effect.fn("milestone4.stage")(function* (large: boolean) {
  const ws = yield* Workspace;
  const item = yield* createItem({ id: "milestone", title: "Segmented GPU export" });
  yield* ws.safeDirectory(".check");

  if (large) {
    yield* seedLarge(item.dir);

    return { kind: "large", primary: yield* save(item, largeFilm) } as const;
  }

  yield* seed(item.dir);
  const primary = yield* save(item, film);
  yield* ws.copy(`${item.dir}/spin.glb`, ".check/spin.glb");
  yield* replaceModel(".check");

  if ((yield* ws.digest(`${item.dir}/spin.glb`)) === (yield* ws.digest(".check/spin.glb")))
    return yield* failure("Expected a different replacement model");

  const copy = Effect.fnUntraced(function* (id: string, composition: Composition) {
    const other = yield* createItem({ id, title: id });

    for (const src of sources(composition))
      yield* ws.copy(`${item.dir}/${src}`, `${other.dir}/${src}`);

    return yield* save(other, composition);
  });

  const [first, second, third] = variants;

  if (!first || !second || !third || variants.length !== 3)
    return yield* failure("Expected three GPU variants");

  return {
    kind: "incremental",
    primary,
    edited,
    audioOnly,
    partial,
    variants: [
      yield* copy("variant-a", first),
      yield* copy("variant-b", second),
      yield* copy("variant-c", third),
    ],
    clean: yield* copy("clean", edited),
    cancel: yield* copy("cancel", edited),
    survivor: yield* copy("survivor", edited),
  } as const;
});

const verify = Effect.fn("milestone4.verify")(function* (
  start: Effect.Success<ReturnType<typeof prepareDesktop>>["start"],
  mode: typeof Mode.Type,
) {
  const ws = yield* Workspace;
  const scenarios = yield* stage(mode === "--large");
  yield* ws.writeText(scenariosFile, yield* Schema.encodeEffect(Scenarios)(scenarios));
  yield* Console.log(`Checking ${scenarios.kind} GPU exports in hidden Electron…`);

  const code = yield* start;

  if (code !== 0) return yield* failure(`Isolated desktop exited ${code}`);

  if (scenarios.kind === "large")
    yield* verifyLarge(`${scenarios.primary.dir}/${largeFilm.output}`);
  else {
    if ((yield* ws.digest(".check/cold.mp4")) !== (yield* ws.digest(".check/warm.mp4")))
      return yield* failure("The warm export changed the published MP4");

    if ((yield* ws.digest(".check/still.mp4")) !== (yield* ws.digest(".check/still-warm.mp4")))
      return yield* failure("The warm one-frame export changed the GLB clip");
    yield* verifyIncremental();
  }

  yield* Console.log(`WebGPU milestone 4 ${scenarios.kind}: PASS`);
});

const main = Effect.gen(function* () {
  const usage = failure("Usage: bun tools/webgpu-milestone4-verify.ts [--dev | --large]");

  const mode = yield* Schema.decodeUnknownEffect(Mode)(Bun.argv[2] ?? "").pipe(
    Effect.mapError(() => usage),
  );

  if (Bun.argv.length !== (mode ? 3 : 2)) return yield* usage;

  const { workspace, start } = yield* prepareDesktop(4, mode);
  yield* verify(start, mode).pipe(Effect.provide(Workspace.layer(workspace)));
});

BunRuntime.runMain(main.pipe(Effect.scoped, Effect.provide(BunServices.layer)));
