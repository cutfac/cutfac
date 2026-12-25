import { tmpdir } from "node:os";

import { Console, Effect, FileSystem, Option, Path } from "effect";
import { build, createServer, type InlineConfig } from "vite";

import { DEV_ENV } from "../electron/devEnv.ts";
import { bindPort } from "../electron/ports.ts";
import { run, runChecked, which } from "../src/core/process.ts";
import { initWorkspace } from "../src/core/workspaceRoot.ts";
import { failure } from "./render-parity-error.ts";
import { fixturePath } from "./webgpu-milestone5-prepare.ts";

const development = Effect.fn("desktop.development")(function* (config: InlineConfig) {
  const serverPort = yield* bindPort(0);
  const vitePort = yield* bindPort(0).pipe(Effect.repeat({ until: (port) => port !== serverPort }));
  const previous = process.env[DEV_ENV.serverPort];
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (previous === undefined) delete process.env[DEV_ENV.serverPort];
      else process.env[DEV_ENV.serverPort] = previous;
    }),
  );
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

const packageSidecar = Effect.fn("desktop.packageSidecar")(function* (base: string, repo: string) {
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

const prepare = Effect.fn("desktop.prepare")(function* (
  base: string,
  milestone: 3 | 4 | 5 | 6,
  mode: string,
) {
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
    envPrefix: "CUTFAC_GPU_VERIFY_ONLY_",
    logLevel: "silent",
  };

  const result = yield* Effect.tryPromise({
    try: () =>
      Bun.build({
        entrypoints: [path.join(repo, `tools/webgpu-milestone${milestone}-electron.ts`)],
        target: "node",
        external: ["electron"],
        format: "esm",
        env: "disable",
        define: {
          CUTFAC_GPU_SOURCE_ROOT: JSON.stringify(dev ? repo : ""),
          CUTFAC_GPU_MODE: JSON.stringify(mode),
          CUTFAC_GPU_MILESTONE: JSON.stringify(milestone),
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
              ...(milestone === 3 || milestone === 6
                ? [path.join(repo, `web/webgpu-milestone${milestone}-verify.html`)]
                : []),
            ],
          },
        },
      }),
    catch: () => failure("Isolated production web build failed"),
  });

  return yield* packageSidecar(base, repo);
});

export const prepareDesktop = Effect.fn("desktop.prepareDesktop")(function* (
  milestone: 3 | 4 | 5 | 6,
  mode: string,
) {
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
  const base = yield* fs.makeTempDirectoryScoped({ directory, prefix: `cutfac-m${milestone}-` });
  const workspace = path.join(base, "workspace");

  if (!(yield* initWorkspace(workspace, { name: "Cutfac GPU verification" })))
    return yield* failure("Could not initialize the temporary workspace");
  yield* Console.log(
    `Preparing isolated ${mode === "--dev" ? "watch sidecar and Vite proxy" : "compiled Resources/bin/cutfac and Resources/web"}…`,
  );
  const launch = yield* prepare(base, milestone, mode);
  const fixture = milestone === 5 ? yield* fixturePath(base, mode === "--dev") : {};
  const profile = path.join(base, "profile");
  const prefix = `[milestone${milestone}] `;

  const start = run(electron, [path.join(base, "main.mjs"), `--user-data-dir=${profile}`], {
    cwd: base,
    env: { PATH: process.env.PATH, HOME: profile, TMPDIR: base, ...launch, ...fixture },
    extendEnv: false,
    forceKillAfter: "5 seconds",
  }).pipe(
    Effect.timeout(milestone === 3 ? "240 seconds" : "25 minutes"),
    Effect.tap(({ stdout }) =>
      Effect.forEach(
        stdout.split("\n").filter((line) => line.startsWith(prefix)),
        (line) => Console.log(line.slice(prefix.length)),
        { discard: true },
      ),
    ),
    Effect.map(({ code }) => code),
  );

  return { workspace, start };
});
