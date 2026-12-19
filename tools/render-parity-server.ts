import { Clock, Effect, Path } from "effect";
import { HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { failure } from "./render-parity-error.ts";

const freePort = () => {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });

  probe.stop(true);

  return probe.port;
};

const spawnChild = Effect.fnUntraced(function* (
  command: string,
  args: ReadonlyArray<string>,
  options: ChildProcess.CommandOptions,
  label: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return yield* spawner
    .spawn(
      ChildProcess.make(command, args, {
        extendEnv: true,
        forceKillAfter: "3 seconds",
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        ...options,
      }),
    )
    .pipe(Effect.mapError((error) => failure(`${label}: ${error.message}`)));
});

const waitForHttp = Effect.fnUntraced(function* (
  label: string,
  url: string,
  handle: ChildProcessSpawner.ChildProcessHandle,
) {
  const client = yield* HttpClient.HttpClient;
  const started = yield* Clock.currentTimeMillis;

  for (;;) {
    if (!(yield* handle.isRunning)) {
      const code = yield* handle.exitCode.pipe(
        Effect.match({ onFailure: () => 1, onSuccess: Number }),
      );

      return yield* failure(`${label} exited with code ${code}`);
    }

    const ok = yield* client.get(url).pipe(
      Effect.map((response) => response.status === 200),
      Effect.orElseSucceed(() => false),
    );

    if (ok) return;

    if ((yield* Clock.currentTimeMillis) - started > 30000)
      return yield* failure(`${label} did not answer ${url} within 30s`);

    yield* Effect.sleep("100 millis");
  }
});

/** Starts the API server and Vite inside the caller's scope; returns the parity page URL. */
export const startServices = Effect.fnUntraced(function* (root: string, repo: string) {
  const path = yield* Path.Path;
  const cli = path.join(repo, "src/cli.ts");
  const apiPort = freePort();
  const vitePort = freePort();

  const server = yield* spawnChild(
    process.execPath,
    [cli, "serve", "--workspace", root, "--port", String(apiPort), "--host", "127.0.0.1"],
    { cwd: repo },
    "Cannot start API server",
  );

  yield* waitForHttp("API server", `http://127.0.0.1:${apiPort}/api/health`, server);

  const vite = yield* spawnChild(
    path.join(repo, "node_modules/.bin/vite"),
    ["--port", String(vitePort), "--strictPort"],
    { cwd: repo, env: { CUTFAC_PORT: String(apiPort) } },
    "Cannot start Vite",
  );

  const pageUrl = `http://localhost:${vitePort}/parity.html`;

  yield* waitForHttp("Vite", pageUrl, vite);

  return pageUrl;
});
