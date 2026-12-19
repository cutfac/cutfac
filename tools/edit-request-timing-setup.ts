import { Clock, Duration, Effect, FileSystem, Option, Path, Stream } from "effect";
import { HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { whichIn } from "../src/core/process.ts";
import { failure, labeled, type ParsedArgs } from "./edit-request-timing-args.ts";

const fakeClaude = `#!/bin/sh
PATH=/bin:/usr/bin
if [ -n "$CUTFAC_EDIT_TIMING_SPAWN_LOG" ]; then
  /usr/bin/perl -MTime::HiRes=time -e 'printf "%.6f\\n", time()' >> "$CUTFAC_EDIT_TIMING_SPAWN_LOG"
fi
head -n 1 >/dev/null
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"sess-timing"}'
printf '%s\\n' '{"type":"result","subtype":"success","session_id":"sess-timing","result":"Done."}'
`;

const unusedFake = '#!/bin/sh\necho "fake agent is not used by edit-request-timing" >&2\nexit 1\n';

export interface EditTimingSetup {
  readonly outDir: string;
  readonly spawnLog: string;
  readonly baseUrl: string;
}

export const prepareSetup = Effect.fn("editRequestTiming.setup")(function* (args: ParsedArgs) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const tree = path.resolve(args.tree);
  const outDir = path.resolve(args.out);
  const wsDir = path.join(outDir, "ws");
  const envDir = path.join(outDir, "env");
  const fakeBin = path.join(outDir, "fake-bin");
  const spawnLog = path.join(outDir, "spawns.log");
  const demoScript = path.join(tree, "tools/composition-demo.ts");
  const cli = path.join(tree, "src/cli.ts");
  const env = {
    HOME: envDir,
    CLAUDE_CONFIG_DIR: path.join(envDir, "claude"),
    CODEX_HOME: path.join(envDir, "codex"),
    XDG_CONFIG_HOME: path.join(envDir, "xdg"),
    CUTFAC_DESKTOP_DATA: path.join(envDir, "desktop-data"),
    CUTFAC_LOG_DIR: path.join(envDir, "logs"),
  };

  if (!(yield* fs.exists(demoScript).pipe(Effect.orElseSucceed(() => false))))
    return yield* failure(`No composition-demo tool at ${demoScript}`);

  if (
    (yield* fs.exists(outDir).pipe(Effect.orElseSucceed(() => false))) &&
    (yield* fs.readDirectory(outDir).pipe(Effect.mapError(labeled(`Cannot read ${outDir}`))))
      .length > 0
  )
    return yield* failure(`${outDir} is not empty; give a fresh --out folder`);

  for (const dir of [outDir, fakeBin, ...Object.values(env)])
    yield* fs
      .makeDirectory(dir, { recursive: true })
      .pipe(Effect.mapError(labeled(`Cannot create ${dir}`)));

  for (const [name, script] of Object.entries({
    claude: fakeClaude,
    codex: unusedFake,
    opencode: unusedFake,
  })) {
    const file = path.join(fakeBin, name);
    yield* fs.writeFileString(file, script).pipe(Effect.mapError(labeled(file)));
    yield* fs.chmod(file, 0o755).pipe(Effect.mapError(labeled(`Cannot chmod ${file}`)));
  }

  yield* fs.writeFileString(spawnLog, "").pipe(Effect.mapError(labeled(spawnLog)));

  const ffmpeg = Bun.which("ffmpeg");
  const ffprobe = Bun.which("ffprobe");

  if (ffmpeg === null || ffprobe === null)
    return yield* failure("ffmpeg and ffprobe must be installed on this machine");

  for (const [name, target] of Object.entries({ bun: process.execPath, ffmpeg, ffprobe })) {
    const link = path.join(fakeBin, name);
    yield* fs.symlink(target, link).pipe(Effect.mapError(labeled(`Cannot link ${link}`)));
  }

  const restrictedPath = [fakeBin, "/bin", "/usr/bin"].join(":");

  for (const agent of ["claude", "codex", "opencode"]) {
    const resolved = Option.getOrUndefined(yield* whichIn(agent, restrictedPath));
    const expected = path.join(fakeBin, agent);
    const elsewhere = yield* Effect.forEach(["/bin", "/usr/bin"], (dir) => whichIn(agent, dir));

    if (resolved !== expected || elsewhere.some((found) => Option.isSome(found)))
      return yield* failure(`Refusing to run: ${agent} resolves to ${resolved ?? "nothing"}`);
  }

  for (const tool of ["bun", "ffmpeg"])
    if (Option.isNone(yield* whichIn(tool, restrictedPath)))
      return yield* failure(`${tool} is not on the restricted PATH ${restrictedPath}`);

  const childEnv = {
    PATH: restrictedPath,
    ...env,
    CUTFAC_EDIT_TIMING_SPAWN_LOG: spawnLog,
    LANG: process.env.LANG ?? "en_US.UTF-8",
    TMPDIR: process.env.TMPDIR ?? envDir,
  };

  const demo = yield* spawner
    .spawn(
      ChildProcess.make(process.execPath, [demoScript, wsDir, "--drafts"], {
        cwd: outDir,
        env: childEnv,
        extendEnv: false,
        stdout: "pipe",
        stderr: "pipe",
        forceKillAfter: "3 seconds",
      }),
    )
    .pipe(Effect.mapError(labeled("Cannot start composition-demo")));
  const [output, code] = yield* Effect.all(
    [
      demo.all.pipe(Stream.decodeText(), Stream.mkString),
      demo.exitCode.pipe(Effect.match({ onFailure: () => 1, onSuccess: Number })),
    ],
    { concurrency: "unbounded" },
  ).pipe(Effect.mapError(labeled("composition-demo")));

  if (code !== 0)
    return yield* failure(`composition-demo exited with code ${code}\n${output.slice(-4000)}`);

  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  probe.stop(true);

  const port = probe.port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const handle = yield* spawner
    .spawn(
      ChildProcess.make(
        process.execPath,
        [cli, "serve", "--workspace", wsDir, "--port", String(port), "--host", "127.0.0.1"],
        {
          cwd: outDir,
          env: childEnv,
          extendEnv: false,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          forceKillAfter: "3 seconds",
        },
      ),
    )
    .pipe(Effect.mapError(labeled("Cannot start server")));

  const serverStarted = yield* Clock.currentTimeMillis;

  for (;;) {
    if (!(yield* handle.isRunning)) {
      const exitCode = yield* handle.exitCode.pipe(
        Effect.match({ onFailure: () => 1, onSuccess: Number }),
      );

      return yield* failure(`Server exited with code ${exitCode}`);
    }

    const ok = yield* HttpClient.get(`${baseUrl}/api/health`).pipe(
      Effect.map((response) => response.status === 200),
      Effect.orElseSucceed(() => false),
    );

    if (ok) break;

    if ((yield* Clock.currentTimeMillis) - serverStarted >= 30000)
      return yield* failure("Server did not become ready within 30s");
    yield* Effect.sleep(Duration.millis(50));
  }

  return { outDir, spawnLog, baseUrl };
});
