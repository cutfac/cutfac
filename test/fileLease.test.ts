// @effect-diagnostics strictEffectProvide:off
import { expect } from "bun:test";
import { hostname } from "node:os";
import path from "node:path";

import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem } from "effect";

import { acquireLock, LockLost } from "../src/core/fileLock.ts";
import { fileKey } from "../src/core/fileName.ts";
import { Workspace } from "../src/core/workspace.ts";
import { STATE_DIR } from "../src/core/workspaceRoot.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

it.live("lease.check fails LockLost once another holder replaces the lock", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-lease-" });

    yield* fs.writeFileString(path.join(root, "cutfac.yaml"), "name: Lease\n");

    yield* Effect.gen(function* () {
      const ws = yield* Workspace;
      const lockRel = `${STATE_DIR}/items/${fileKey("lease")}.lock`;

      yield* Effect.scoped(
        Effect.gen(function* () {
          const lease = yield* acquireLock(lockRel);

          yield* ws.remove(lockRel);
          yield* ws.claimFolder(lockRel);
          yield* ws.claimFile(`${lockRel}/heartbeat`, "");
          yield* ws.claimFile(
            `${lockRel}/meta.json`,
            JSON.stringify({
              token: "other",
              pid: process.pid,
              hostname: hostname(),
              createdAt: "2026-01-01T00:00:00.000Z",
            }),
          );

          const error = yield* Effect.flip(lease.check);

          expect(error).toBeInstanceOf(LockLost);
        }),
      );
    }).pipe(Effect.provide(Workspace.layer(root)));
  }),
);
