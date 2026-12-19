// @effect-diagnostics strictEffectProvide:off
import { expect } from "bun:test";
import path from "node:path";

import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Ref, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { fileKey } from "../src/core/fileName.ts";
import { withItemLock } from "../src/core/itemLock.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { STATE_DIR } from "../src/core/workspaceRoot.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

const FIXTURE = path.join(import.meta.dir, "fixtures", "mutate-item-child.ts");

const tempRoot = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-lock-" });

  yield* fs.writeFileString(path.join(root, "cutfac.yaml"), "name: Lock\n");

  return root;
});

it.live(
  "four processes appending to one item keep all 100 lines",
  () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;

      const item = yield* createItem({ title: "Shared" }).pipe(
        Effect.provide(Workspace.layer(root)),
      );

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const runChild = (index: number) =>
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(
            ChildProcess.make(process.execPath, [FIXTURE, root, item.id, String(index), "25"]),
          );

          const [stdout, stderr, code] = yield* Effect.all(
            [
              handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
              handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
              handle.exitCode,
            ],
            { concurrency: "unbounded" },
          );

          if (code !== 0) throw new Error(`child ${index} exited ${code}: ${stderr}`);

          return stdout;
        });

      yield* Effect.forEach([0, 1, 2, 3], runChild, { concurrency: "unbounded" });

      const after = yield* getItem(item.id).pipe(Effect.provide(Workspace.layer(root)));
      const lines = (after.doc.notes ?? "").split("\n");

      const expected = Array.from({ length: 25 }, (_, i) =>
        [0, 1, 2, 3].map((child) => `${child}-${i}`),
      ).flat();

      expect(lines.length).toBe(100);
      expect(lines.toSorted()).toEqual(expected.toSorted());
    }),
  60_000,
);

it.live(
  "ten workspace instances recover one stale lock without overlapping holders",
  () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const fs = yield* FileSystem.FileSystem;
      const id = "race";
      const lockRel = `${STATE_DIR}/compositions/${fileKey(id)}.lock`;
      const legacy = path.join(root, lockRel);

      yield* fs.makeDirectory(path.join(root, STATE_DIR, "compositions"), { recursive: true });
      yield* fs.writeFileString(legacy, "stale");
      const old = new Date(0);
      yield* fs.utimes(legacy, old, old);

      const state = yield* Ref.make({ holders: 0, max: 0, acquired: 0 });

      const contend = () =>
        withItemLock(
          "composition",
          { id },
          Effect.gen(function* () {
            yield* Ref.update(state, (current) => {
              const holders = current.holders + 1;

              return {
                holders,
                max: Math.max(current.max, holders),
                acquired: current.acquired + 1,
              };
            });
            yield* Effect.sleep("30 millis");
            yield* Ref.update(state, (current) => ({ ...current, holders: current.holders - 1 }));
          }),
        ).pipe(
          Effect.catchTag("Conflict", () => Effect.void),
          Effect.provide(Workspace.layer(root)),
        );

      yield* Effect.all(Array.from({ length: 10 }, contend), { concurrency: "unbounded" });

      const end = yield* Ref.get(state);
      expect(end.max).toBe(1);
      expect(end.acquired).toBeGreaterThanOrEqual(1);
    }),
  30_000,
);
