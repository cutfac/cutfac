import { expect } from "bun:test";
import { join } from "node:path";

import { Clock, Effect, FileSystem, Layer, Option } from "effect";

import { connectCodex, mcpLaunch } from "../src/core/agents.ts";
import { codexCleanup } from "../src/core/codexCleanup.ts";
import { codexConfigFile } from "../src/core/codexConfig.ts";
import { TempRoots } from "../src/core/codexEntries.ts";
import { breakAbandoned, CodexLockWait, codexLockPath } from "../src/core/codexLock.ts";
import { CommandFailed } from "../src/core/errors.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { cutfacTable, fakeCodexHome } from "./fakeCodex.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Test"), fakeAgents));

type FakeCodex = Effect.Success<ReturnType<typeof fakeCodexHome>>;

/** Where Cutfac locks `codex`'s config, once there is a Codex folder, as when it connects. */
const lockOf = (codex: FakeCodex) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    yield* fs.makeDirectory(codex.dir, { recursive: true });

    return yield* codex.provide(
      Effect.flatMap(codexConfigFile(), ({ file }) => codexLockPath(file)),
    );
  });

/** Make `path` a folder last changed `ageMs` ago, removed when the test ends. */
const folderAged = (path: string, ageMs: number, owner?: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const then = new Date((yield* Clock.currentTimeMillis) - ageMs);

    yield* fs.makeDirectory(path);
    yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(path, { recursive: true })));

    if (owner !== undefined) yield* fs.writeFileString(join(path, "owner"), owner);
    yield* fs.utimes(path, then, then);
  }).pipe(Effect.orDie);

/** Lock `codex`'s config as a Cutfac with process `pid` would, `ageMs` ago; say where. */
const lockAs = (codex: FakeCodex, pid: number, ageMs = 0) =>
  Effect.gen(function* () {
    const lock = yield* lockOf(codex);

    yield* folderAged(lock, ageMs, `${pid}\nsomeone-else`);

    return lock;
  });

const goneProcess = Effect.promise(async () => {
  const child = Bun.spawn(["true"]);

  await child.exited;

  return child.pid;
});

const connect = (codex: FakeCodex, root: string) =>
  codex
    .provide(connectCodex(mcpLaunch({ command: "/opt/cutfac", args: [] }, root)))
    .pipe(Effect.provideService(TempRoots, []), Effect.provideService(CodexLockWait, 300));

it.live("breaks a lock left by a Cutfac that is no longer running", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const ws = yield* Workspace;
    const codex = yield* fakeCodexHome();
    const lock = yield* lockAs(codex, yield* goneProcess);
    const connection = yield* connect(codex, ws.root);

    expect(connection.ok).toBe(true);
    expect(Object.keys(yield* codex.servers)).toEqual(["cutfac-test"]);
    expect(yield* fs.exists(lock)).toBe(false);
  }),
);

it.live("waits for a Cutfac that holds the lock, then gives up without writing", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const ws = yield* Workspace;
    const codex = yield* fakeCodexHome();
    const lock = yield* lockAs(codex, process.pid);
    const connection = yield* connect(codex, ws.root);

    expect(connection).toMatchObject({
      ok: false,
      detail: expect.stringContaining("Another Cutfac is changing"),
    });
    expect(yield* codex.text).toBe("");
    expect(yield* fs.exists(lock)).toBe(true);
  }),
);

it.live("an applied cleanup gives up while the lock is held, and a dry run doesn't need it", () =>
  Effect.gen(function* () {
    const codex = yield* fakeCodexHome();
    const seeded = cutfacTable("cutfac-gone", join(codex.base, "gone"));

    yield* codex.seed(seeded);
    yield* lockAs(codex, process.pid);

    const run = (apply: boolean) =>
      codex
        .provide(codexCleanup(apply))
        .pipe(Effect.provideService(TempRoots, []), Effect.provideService(CodexLockWait, 300));

    const applied = yield* Effect.flip(run(true));
    const dry = yield* run(false);

    expect(applied).toBeInstanceOf(CommandFailed);
    expect(dry.verdicts.map(({ remove }) => remove)).toEqual([true]);
    expect(yield* codex.text).toBe(seeded);
  }),
);

const MINUTE = 60_000;

it.live("never breaks the lock of a Cutfac still running, however long it has stood", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const ws = yield* Workspace;
    const codex = yield* fakeCodexHome();
    const lock = yield* lockAs(codex, process.pid, 5 * MINUTE);
    const connection = yield* connect(codex, ws.root);

    expect(connection.ok).toBe(false);
    expect(yield* fs.readFileString(join(lock, "owner"))).toBe(`${process.pid}\nsomeone-else`);
  }),
);

const ABANDONED = [
  ["a lock that has stood ten minutes, whatever its process", process.pid, 11 * MINUTE, true],
  ["a lock that got no owner within 30 seconds", undefined, MINUTE, true],
  ["a lock just taken that has no owner yet", undefined, 0, false],
] as const;

for (const [label, pid, ageMs, broken] of ABANDONED) {
  it.live(`${broken ? "breaks" : "waits on"} ${label}`, () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();

      yield* folderAged(
        yield* lockOf(codex),
        ageMs,
        pid === undefined ? undefined : `${pid}\nsomeone-else`,
      );

      expect((yield* connect(codex, ws.root)).ok).toBe(broken);
    }),
  );
}

it.live("leaves a lock left behind to the Cutfac already breaking it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const ws = yield* Workspace;
    const codex = yield* fakeCodexHome();
    const lock = yield* lockAs(codex, yield* goneProcess);

    yield* folderAged(`${lock}.breaker`, 0);
    const connection = yield* connect(codex, ws.root);

    expect(connection.ok).toBe(false);
    expect(yield* fs.exists(join(lock, "owner"))).toBe(true);
  }),
);

it.live("takes over from a Cutfac that died while breaking a lock", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const ws = yield* Workspace;
    const codex = yield* fakeCodexHome();
    const lock = yield* lockAs(codex, yield* goneProcess);

    yield* folderAged(`${lock}.breaker`, MINUTE);
    const connection = yield* connect(codex, ws.root);

    expect(connection.ok).toBe(true);
    expect([yield* fs.exists(lock), yield* fs.exists(`${lock}.breaker`)]).toEqual([false, false]);
  }),
);

it.live("breaks a lock only while it has the owner it was judged abandoned with", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const codex = yield* fakeCodexHome();
    const gone = yield* goneProcess;
    const lock = yield* lockOf(codex);

    yield* folderAged(lock, MINUTE, `${gone}\ntaken-since`);
    yield* breakAbandoned(lock, Option.some(`${gone}\njudged`));
    yield* breakAbandoned(lock, Option.none());

    expect([yield* fs.exists(lock), yield* fs.exists(`${lock}.breaker`)]).toEqual([true, false]);
  }),
);
