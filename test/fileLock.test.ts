// @effect-diagnostics strictEffectProvide:off
import { expect } from "bun:test";
import { hostname } from "node:os";
import path from "node:path";

import { BunServices } from "@effect/platform-bun";
import { Clock, Effect, FileSystem } from "effect";

import { Conflict } from "../src/core/errors.ts";
import { fileKey } from "../src/core/fileName.ts";
import { withItemLock } from "../src/core/itemLock.ts";
import { createItem, getItem, mutateItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { STATE_DIR } from "../src/core/workspaceRoot.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

const tempRoot = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-file-lock-" });

  yield* fs.writeFileString(path.join(root, "cutfac.yaml"), "name: Lock\n");

  return root;
});

const meta = (token: string, pid: number) =>
  JSON.stringify({
    token,
    pid,
    hostname: hostname(),
    createdAt: "2026-01-01T00:00:00.000Z",
  });

const compositionLock = (root: string, id: string) =>
  path.join(root, `${STATE_DIR}/compositions/${fileKey(id)}.lock`);

it.live("a legacy lock file naming a live process is recovered once its mtime is stale", () =>
  Effect.gen(function* () {
    const root = yield* tempRoot;
    const fs = yield* FileSystem.FileSystem;
    const id = "legacy-live";
    const lock = compositionLock(root, id);

    yield* fs.makeDirectory(path.dirname(lock), { recursive: true });
    yield* fs.writeFileString(lock, String(process.ppid));
    const old = new Date((yield* Clock.currentTimeMillis) - 120_000);
    yield* fs.utimes(lock, old, old);

    const result = yield* withItemLock("composition", { id }, Effect.succeed("ran")).pipe(
      Effect.provide(Workspace.layer(root)),
    );

    expect(result).toBe("ran");
  }),
);

it.live("a new-format lock with an old heartbeat and a live pid is recovered", () =>
  Effect.gen(function* () {
    const root = yield* tempRoot;
    const fs = yield* FileSystem.FileSystem;
    const id = "old-heartbeat";
    const lock = compositionLock(root, id);

    yield* fs.makeDirectory(lock, { recursive: true });
    yield* fs.writeFileString(path.join(lock, "heartbeat"), "");
    const old = new Date((yield* Clock.currentTimeMillis) - 120_000);
    yield* fs.utimes(path.join(lock, "heartbeat"), old, old);
    yield* fs.writeFileString(path.join(lock, "meta.json"), meta("other", process.pid));

    const result = yield* withItemLock("composition", { id }, Effect.succeed("ran")).pipe(
      Effect.provide(Workspace.layer(root)),
    );

    expect(result).toBe("ran");
  }),
);

it.live("a fresh new-format lock held by a live lease is not recovered", () =>
  Effect.gen(function* () {
    const root = yield* tempRoot;
    const fs = yield* FileSystem.FileSystem;
    const id = "fresh-live";
    const lock = compositionLock(root, id);

    yield* fs.makeDirectory(lock, { recursive: true });
    yield* fs.writeFileString(path.join(lock, "heartbeat"), "");
    yield* fs.writeFileString(path.join(lock, "meta.json"), meta("other", process.pid));

    const error = yield* Effect.flip(
      withItemLock("composition", { id }, Effect.succeed("ran")).pipe(
        Effect.provide(Workspace.layer(root)),
      ),
    );

    expect(error).toBeInstanceOf(Conflict);
  }),
);

it.live("mutateItem does not write after another holder breaks its lease", () =>
  Effect.gen(function* () {
    const root = yield* tempRoot;

    yield* Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Fenced", notes: "original" });
      const lockRel = `${STATE_DIR}/items/${fileKey(item.id)}.lock`;

      const error = yield* Effect.flip(
        mutateItem(item.id, (doc) =>
          Effect.gen(function* () {
            yield* ws.remove(lockRel);
            yield* ws.claimFolder(lockRel);
            yield* ws.claimFile(`${lockRel}/heartbeat`, "");
            yield* ws.claimFile(`${lockRel}/meta.json`, meta("other", process.pid));

            return { ...doc, notes: "changed" };
          }),
        ),
      );

      expect(error).toBeInstanceOf(Conflict);
      expect((yield* getItem(item.id)).doc.notes).toBe("original");
    }).pipe(Effect.provide(Workspace.layer(root)));
  }),
);
