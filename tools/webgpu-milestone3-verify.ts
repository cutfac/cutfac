// @effect-diagnostics strictEffectProvide:off
import { tmpdir } from "node:os";

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem, Option, Path, Schema } from "effect";
import { build, createServer, type InlineConfig } from "vite";

import { DEV_ENV } from "../electron/devEnv.ts";
import { bindPort } from "../electron/ports.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { createItem } from "../src/core/items.ts";
import { run, runChecked, which } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { initWorkspace } from "../src/core/workspaceRoot.ts";
import { buildMinimalTestGlb } from "../web/src/lib/gpu/gpu-scene3d-math.ts";
import { failure } from "./render-parity-error.ts";
import { generateMedia } from "./render-parity-media.ts";
import { colorFilm } from "./webgpu-milestone3-color.ts";
import { film, itemId, partial } from "./webgpu-milestone3-fixture.ts";
import { readPreview, verifyOutput } from "./webgpu-milestone3-media.ts";
import { playbackFilm } from "./webgpu-milestone3-playback.ts";

const Mode = Schema.Literals(["", "--dev", "--color", "--playback"]);

const development = Effect.fn("milestone3.development")(function* (config: InlineConfig) {
  const serverPort = yield* bindPort(0);
  const vitePort = yield* bindPort(0).pipe(Effect.repeat({ until: (port) => port !== serverPort }));
  process.env[DEV_ENV.serverPort] = String(serverPort);

  const server = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        createServer({
          ...config,
          // Serve renderer ESM from the trusted checkout, not /@fs/<temporary-cache>.
          optimizeDeps: { exclude: ["effect", "mediabunny", "three"] },
          server: { host: "127.0.0.1", port: vitePort, strictPort: true },
        }),
      catch: () => failure("Cannot create isolated Vite server"),
    }),
    (vite) => Effect.promise(() => vite.close()),
  );

  yield* Effect.tryPromise({
    try: () => server.listen(),
    catch: () => failure("Cannot start isolated Vite server"),
  });

  return {
    [DEV_ENV.serverPort]: String(serverPort),
    [DEV_ENV.url]: `http://127.0.0.1:${vitePort}`,
  };
});

const packageSidecar = Effect.fn("milestone3.packageSidecar")(function* (
  base: string,
  repo: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const binary = path.join(base, "Resources/bin/cutfac");
  const media = path.join(base, "media-tools");
  const env = { PATH: "/usr/bin:/bin", HOME: path.join(base, "profile"), TMPDIR: base };
  const options = { cwd: base, env, extendEnv: false };
  yield* fs.makeDirectory(path.dirname(binary), { recursive: true });
  yield* runChecked(
    process.execPath,
    [
      "--no-env-file",
      "build",
      "--compile",
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      "--env=disable",
      path.join(repo, "src/cli.ts"),
      "--outfile",
      binary,
    ],
    options,
  ).pipe(Effect.mapError(() => failure("Isolated sidecar compilation failed")));

  if (
    process.arch === "arm64" &&
    (yield* run("/usr/bin/codesign", ["--verify", binary], options)).code !== 0
  ) {
    yield* runChecked("/usr/bin/codesign", ["--force", "--sign", "-", binary], options);
    yield* runChecked("/usr/bin/codesign", ["--verify", binary], options);
    yield* Console.log("Applied a local ad-hoc signature to the temporary sidecar");
  }

  // The packaged runtime gets the installed media tools but no Bun or source CLI on PATH.
  yield* fs.makeDirectory(media);

  for (const program of ["ffmpeg", "ffprobe"]) {
    const found = yield* which(program);

    if (Option.isNone(found)) return yield* failure(`${program} is required for this verification`);
    yield* fs.symlink(yield* fs.realPath(found.value), path.join(media, program));
  }

  return { PATH: `${media}:${env.PATH}` };
});

const prepare = Effect.fn("milestone3.prepare")(function* (base: string, mode: typeof Mode.Type) {
  const dev = mode === "--dev";
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repo = path.resolve(import.meta.dir, "..");
  yield* fs.makeDirectory(path.join(base, "profile"));

  const config: InlineConfig = {
    configFile: path.join(repo, "vite.config.ts"),
    configLoader: "native",
    root: path.join(repo, "web"),
    cacheDir: path.join(base, "vite-cache"),
    envDir: false,
    envPrefix: "CUTFAC_M3_VERIFY_ONLY_",
    logLevel: "silent",
  };

  const result = yield* Effect.tryPromise({
    try: () =>
      Bun.build({
        entrypoints: [path.join(repo, "tools/webgpu-milestone3-electron.ts")],
        target: "node",
        external: ["electron"],
        format: "esm",
        env: "disable",
        define: {
          CUTFAC_M3_SOURCE_ROOT: JSON.stringify(dev ? repo : ""),
          CUTFAC_M3_PLAYBACK: JSON.stringify(mode === "--playback"),
        },
        outdir: base,
        naming: "main.mjs",
      }),
    catch: () => failure("Isolated Electron build failed"),
  });

  if (!result.success) return yield* failure("Isolated Electron bundle was not built");

  if (dev) {
    yield* fs.makeDirectory(path.join(base, "src"));
    yield* fs.writeFileString(
      path.join(base, "src/cli.ts"),
      `import ${JSON.stringify(path.join(repo, "src/cli.ts"))};\n`,
    );

    return yield* development(config);
  }

  yield* Effect.tryPromise({
    try: () =>
      build({
        ...config,
        build: {
          outDir: path.join(base, "Resources/web"),
          rolldownOptions: {
            input: [
              path.join(repo, "web/index.html"),
              path.join(repo, "web/webgpu-milestone3-verify.html"),
            ],
          },
        },
      }),
    catch: () => failure("Isolated production web build failed"),
  });

  return yield* packageSidecar(base, repo);
});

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
  base: string,
  electron: string,
  launch: Readonly<Record<string, string | undefined>>,
  mode: typeof Mode.Type,
) {
  const color = mode === "--color";
  const playback = mode === "--playback";
  const ws = yield* Workspace;
  const path = yield* Path.Path;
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
  const profile = path.join(base, "profile");

  const result = yield* run(electron, [path.join(base, "main.mjs"), `--user-data-dir=${profile}`], {
    cwd: base,
    env: { PATH: process.env.PATH, HOME: profile, TMPDIR: base, ...launch },
    extendEnv: false,
    forceKillAfter: "5 seconds",
  }).pipe(Effect.timeout("240 seconds"));

  for (const line of result.stdout.split("\n"))
    if (line.startsWith("[milestone3] ")) yield* Console.log(line.slice(13));

  if (playback) {
    if (result.code !== 0) return yield* failure(`Playback verification exited ${result.code}`);

    return yield* Console.log("WebGPU milestone 3 playback: PASS");
  }

  if (result.code !== 0 && !(yield* ws.exists(".check/preview-0.png")))
    return yield* failure(`Desktop exited ${result.code} without a preview`);

  const preview = yield* readPreview(color);

  if (result.code !== 0) return yield* failure(`Isolated desktop exited ${result.code}`);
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

  if (process.platform !== "darwin") return yield* failure("Requires macOS with Metal");
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const electron = path.resolve(
    import.meta.dir,
    "../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
  );

  if (!(yield* fs.exists(electron)))
    return yield* failure("The project Electron binary is not installed");
  const directory = path.join(yield* fs.realPath(tmpdir()), "opencode");
  yield* fs.makeDirectory(directory, { recursive: true });
  const base = yield* fs.makeTempDirectoryScoped({ directory, prefix: "cutfac-m3-" });
  const workspace = path.join(base, "workspace");

  if (!(yield* initWorkspace(workspace, { name: "Cutfac GPU verification" })))
    return yield* failure("Could not initialize the temporary workspace");
  yield* Console.log(
    `Preparing isolated ${mode === "--dev" ? "watch sidecar and Vite proxy" : "compiled Resources/bin/cutfac and Resources/web"}…`,
  );
  const launch = yield* prepare(base, mode);
  yield* Console.log(
    mode === "--playback"
      ? "Checking production CompositionPreview playback in hidden Electron…"
      : "Checking production preview, full export and cross-cut range…",
  );
  yield* verify(base, electron, launch, mode).pipe(Effect.provide(Workspace.layer(workspace)));
});

BunRuntime.runMain(main.pipe(Effect.scoped, Effect.provide(BunServices.layer)));
