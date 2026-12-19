// @effect-diagnostics strictEffectProvide:off
import { expect } from "bun:test";
import path from "node:path";

import { BunServices } from "@effect/platform-bun";
import { Clock, Deferred, Effect, FileSystem, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { acquireLock, withLock } from "../src/core/fileLock.ts";
import { fileKey } from "../src/core/fileName.ts";
import { Workspace } from "../src/core/workspace.ts";
import { STATE_DIR } from "../src/core/workspaceRoot.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

const HOLD_FIXTURE = path.join(import.meta.dir, "fixtures", "hold-lock.ts");

const tempRoot = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-heartbeat-" });

  yield* fs.writeFileString(path.join(root, "cutfac.yaml"), "name: Heartbeat\n");

  return root;
});

it.live(
  "a lease heartbeat is touched at the current time",
  () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const lockRel = `${STATE_DIR}/items/${fileKey("touch")}.lock`;

      yield* Effect.gen(function* () {
        const ws = yield* Workspace;

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* acquireLock(lockRel, { staleMs: 300 });
            yield* Effect.sleep("150 millis");

            const info = yield* ws.stat(`${lockRel}/heartbeat`);
            const now = yield* Clock.currentTimeMillis;

            expect(Math.abs(info.mtime - now)).toBeLessThan(5_000);
          }),
        );
      }).pipe(Effect.provide(Workspace.layer(root)));
    }),
  30_000,
);

it.live(
  "a lock with a live pid but a naturally stale heartbeat is recovered",
  () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const lockRel = `${STATE_DIR}/items/${fileKey("aged")}.lock`;
      const ready = yield* Deferred.make<void>();

      const handle = yield* spawner.spawn(
        ChildProcess.make(process.execPath, [HOLD_FIXTURE, root, lockRel]),
      );

      yield* Effect.gen(function* () {
        yield* handle.stderr.pipe(Stream.decodeText(), Stream.runDrain, Effect.forkScoped);
        yield* handle.stdout.pipe(
          Stream.decodeText(),
          Stream.tap((chunk) =>
            chunk.includes("ready") ? Deferred.succeed(ready, undefined) : Effect.void,
          ),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* Deferred.await(ready);
        yield* Effect.sync(() => process.kill(handle.pid, "SIGSTOP"));
        yield* Effect.sleep("300 millis");

        yield* Effect.gen(function* () {
          const result = yield* withLock(lockRel, () => Effect.succeed("recovered"), {
            staleMs: 200,
            timeoutMs: 0,
          });

          expect(result).toBe("recovered");
        }).pipe(Effect.provide(Workspace.layer(root)));
      }).pipe(Effect.ensuring(handle.kill({ killSignal: "SIGKILL" }).pipe(Effect.ignore)));
    }),
  30_000,
);
