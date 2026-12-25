// @effect-diagnostics strictEffectProvide:off
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, Schema } from "effect";

import { saveFilm } from "../src/core/compositionStore.ts";
import { createItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { buildMinimalTestGlb } from "../web/src/lib/gpu/gpu-scene3d-math.ts";
import { failure } from "./render-parity-error.ts";
import { generateMedia } from "./render-parity-media.ts";
import { prepareDesktop } from "./webgpu-desktop-prepare.ts";
import { colorFilm } from "./webgpu-milestone3-color.ts";
import { film, itemId, partial } from "./webgpu-milestone3-fixture.ts";
import { readPreview, verifyOutput } from "./webgpu-milestone3-media.ts";
import { playbackFilm } from "./webgpu-milestone3-playback.ts";

const Mode = Schema.Literals(["", "--dev", "--color", "--playback"]);

// Workspace.digest uses Bun's file hasher; check the desktop receipt here, not in Electron.
const verifyDelivery = Effect.fn("milestone3.verifyDelivery")(
  function* (dir: string) {
    const ws = yield* Workspace;
    const file = yield* ws.readText(".check/download");
    const digest = yield* ws.digest(`${dir}/${film.output}`);

    if (file !== `${dir}/history/compositions/${digest}.mp4` || (yield* ws.digest(file)) !== digest)
      return yield* failure("Board download did not retain the verified published master");
    yield* Console.log(
      "Board download: retained history MP4 name and contents match master digest",
    );
  },
  Effect.catchTag("WorkspaceError", () => Effect.fail(failure("Cannot verify retained download"))),
);

const verify = Effect.fn("milestone3.verify")(function* (
  start: Effect.Success<ReturnType<typeof prepareDesktop>>["start"],
  mode: typeof Mode.Type,
) {
  const color = mode === "--color";
  const playback = mode === "--playback";
  const ws = yield* Workspace;
  const item = yield* createItem({ id: itemId, title: "Orbit 03" });

  if (!color && !playback) {
    yield* ws.writeBytes(`${item.dir}/spin.glb`, buildMinimalTestGlb("#128aff"));

    for (const name of ["sync30.mp4", "badge.png"] as const)
      yield* generateMedia(yield* ws.abs(`${item.dir}/${name}`), name);
  }

  const composition = playback
    ? yield* playbackFilm(item.dir)
    : color
      ? yield* colorFilm(item.dir)
      : film;

  const revision = yield* saveFilm(item, composition, undefined);
  const code = yield* start;

  if (playback) {
    if (code !== 0) return yield* failure(`Playback verification exited ${code}`);

    return yield* Console.log("WebGPU milestone 3 playback: PASS");
  }

  if (code !== 0 && !(yield* ws.exists(".check/preview-0.png")))
    return yield* failure(`Desktop exited ${code} without a preview`);

  const preview = yield* readPreview(color);

  if (code !== 0) return yield* failure(`Isolated desktop exited ${code}`);
  yield* verifyOutput(`${item.dir}/${film.output}`, preview, { from: 0, until: 72 }, color);

  if (mode === "--dev") yield* verifyDelivery(item.dir);
  yield* verifyOutput(
    `${item.dir}/review/ranges/${revision}-${partial.from}-${partial.until}.mp4`,
    preview,
    partial,
    color,
  );
  yield* Console.log("WebGPU milestone 3: PASS");
});

const main = Effect.gen(function* () {
  const usage = failure(
    "Usage: bun tools/webgpu-milestone3-verify.ts [--dev | --color | --playback]",
  );

  const mode = yield* Schema.decodeUnknownEffect(Mode)(Bun.argv[2] ?? "").pipe(
    Effect.mapError(() => usage),
  );

  if (Bun.argv.length !== (mode ? 3 : 2)) return yield* usage;

  const { workspace, start } = yield* prepareDesktop(3, mode);
  yield* Console.log(
    mode === "--playback"
      ? "Checking production CompositionPreview playback in hidden Electron…"
      : "Checking production preview, full export and cross-cut range…",
  );
  yield* verify(start, mode).pipe(Effect.provide(Workspace.layer(workspace)));
});

BunRuntime.runMain(main.pipe(Effect.scoped, Effect.provide(BunServices.layer)));
