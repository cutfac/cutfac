import { Deferred, Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { attempt, failure } from "./sse-latency-args.ts";

export const freePort = () => {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  probe.stop(true);

  return probe.port;
};

export const spawnChild = Effect.fnUntraced(function* (
  args: ReadonlyArray<string>,
  options: ChildProcess.CommandOptions,
  label: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return yield* attempt(label)(
    spawner.spawn(
      ChildProcess.make(process.execPath, args, {
        extendEnv: false,
        forceKillAfter: "1 second",
        ...options,
      }),
    ),
  );
});

export const monitorProcess = Effect.fnUntraced(function* (
  handle: ChildProcessSpawner.ChildProcessHandle,
  label: string,
) {
  const exited = yield* Deferred.make<number>();

  yield* Effect.forkScoped(
    handle.exitCode.pipe(
      Effect.match({ onFailure: () => 1, onSuccess: Number }),
      Effect.flatMap((code) => Deferred.succeed(exited, code)),
    ),
  );

  return () =>
    Deferred.await(exited).pipe(
      Effect.flatMap((code) => failure(`${label} exited with code ${code}`)),
    );
});
