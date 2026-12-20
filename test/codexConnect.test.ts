import { describe, expect } from "bun:test";
import { basename, dirname, join } from "node:path";

// A test opens a workspace through a link it makes first, so it provides that workspace itself.
// @effect-diagnostics strictEffectProvide:off
import { Effect, Fiber, FileSystem, Layer, Ref } from "effect";

import { connectCodex, mcpLaunch } from "../src/core/agents.ts";
import { TempRoots, registerCodex } from "../src/core/codexEntries.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { codexTable, cutfacTable, fakeCodexHome } from "./fakeCodex.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Test"), fakeAgents));

const launch = (root: string) => mcpLaunch({ command: "/opt/cutfac", args: [] }, root);

type FakeCodex = Effect.Success<ReturnType<typeof fakeCodexHome>>;

/** Connect Codex for this workspace through `codex`, with only `temp` counted as temporary. */
const connect = (codex: FakeCodex, root: string, temp: ReadonlyArray<string> = []) =>
  codex.provide(connectCodex(launch(root))).pipe(Effect.provideService(TempRoots, temp));

/** Register `root` as `cutfac-test`, or under its own name when that is taken, through `codex`. */
const register = (codex: FakeCodex, root: string, env: Readonly<Record<string, string>> = {}) =>
  codex
    .provide(registerCodex(codex.bin, launch(root), root, "cutfac-test"), env)
    .pipe(Effect.provideService(TempRoots, []));

/** The entries in `codex`'s config that start the server for `root`. */
const entriesFor = (codex: FakeCodex, root: string) =>
  Effect.map(codex.servers, (servers) =>
    Object.entries(servers).filter(([, entry]) => entry.args?.at(-1) === root),
  );

const anotherRoot = Effect.flatMap(FileSystem.FileSystem, (fs) =>
  fs.makeTempDirectoryScoped({ prefix: "cutfac-other-" }),
).pipe(Effect.orDie);

/** A config where `root`'s server is registered under the workspace's old and legacy names. */
const renamed = (root: string) =>
  `${cutfacTable("cutfac-old-name", root)}\n${cutfacTable("content-factory-test", root)}`;

describe("connectCodex", () => {
  it.live("registers for someone who has never run Codex, with no ~/.codex yet", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();
      const connection = yield* connect(codex, ws.root);

      expect(connection.ok).toBe(true);
      expect(yield* entriesFor(codex, ws.root)).toEqual([["cutfac-test", launch(ws.root)]]);
    }),
  );

  it.live("leaves the user's Codex config alone for a workspace in a temporary folder", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();
      const seeded = `# mine\n${cutfacTable("cutfac-test", "/elsewhere")}\n${cutfacTable("content-factory-test", ws.root)}`;

      yield* codex.seed(seeded);
      const connection = yield* connect(codex, ws.root, [dirname(ws.root)]);

      expect(connection.ok).toBe(false);
      expect(yield* codex.text).toBe(seeded);
    }),
  );

  it.live("counts a workspace opened through a link into a temporary folder as temporary", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const codex = yield* fakeCodexHome();
      const temp = join(codex.base, "tmp");
      const alias = join(codex.base, "ws");

      yield* fs.makeDirectory(join(temp, "ws"), { recursive: true });
      yield* fs.writeFileString(join(temp, "ws", "cutfac.yaml"), "name: Test\n");
      yield* fs.symlink(join(temp, "ws"), alias);

      const connection = yield* connect(codex, alias, [temp]).pipe(
        Effect.provide(Workspace.layer(alias)),
      );

      expect(connection.ok).toBe(false);
      expect(yield* codex.servers).toEqual({});
    }),
  );

  it.live("leaves it alone while Cutfac's own data folder is a temporary one", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();

      const connection = yield* codex
        .provide(connectCodex(launch(ws.root)), { CUTFAC_DESKTOP_DATA: join(codex.base, "data") })
        .pipe(Effect.provideService(TempRoots, [codex.base]));

      expect(connection.ok).toBe(false);
      expect(yield* codex.servers).toEqual({});
    }),
  );

  it.live("writes nothing while config.toml is a link to a file that isn't there", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();
      const target = join(codex.base, "gone", "config.toml");

      yield* fs.makeDirectory(join(codex.base, "gone"));
      yield* fs.makeDirectory(codex.dir);
      yield* fs.symlink(target, join(codex.dir, "config.toml"));
      const connection = yield* connect(codex, ws.root);

      expect(connection.ok).toBe(false);
      expect(yield* fs.exists(target)).toBe(false);
    }),
  );

  const takenBy = [
    ["another workspace's server", (other: string) => cutfacTable("cutfac-test", other)],
    ["a server the user set up", () => codexTable("cutfac-test", "node", ["/opt/tools/mcp.js"])],
  ] as const;

  for (const [label, table] of takenBy) {
    it.live(`keeps ${label} under the same name and registers this root beside it`, () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const codex = yield* fakeCodexHome();

        yield* codex.seed(table(yield* anotherRoot));
        const before = (yield* codex.servers)["cutfac-test"];
        const connection = yield* connect(codex, ws.root);
        const ours = yield* entriesFor(codex, ws.root);

        expect((yield* codex.servers)["cutfac-test"]).toEqual(before);
        expect(ours).toEqual([
          [expect.stringMatching(/^cutfac-test-[0-9a-f]{6}$/), launch(ws.root)],
        ]);
        expect(connection).toMatchObject({
          ok: true,
          detail: expect.stringContaining(ours[0]?.[0] ?? "?"),
        });
      }),
    );
  }

  it.live("never takes a bare cutfac entry for this workspace's own", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();

      yield* codex.seed(cutfacTable("cutfac", ws.root));
      yield* connect(codex, ws.root);

      expect(Object.keys(yield* codex.servers).toSorted()).toEqual(["cutfac", "cutfac-test"]);
    }),
  );

  it.live(
    "connecting twice leaves one entry for this root and the rest of the file as it was",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const codex = yield* fakeCodexHome();
        const other = yield* anotherRoot;

        yield* codex.seed(
          `# my servers\n${codexTable("github", "gh-mcp", [])}\n${cutfacTable("cutfac-test", other)}`,
        );
        yield* connect(codex, ws.root);
        yield* connect(codex, ws.root);
        const servers = yield* codex.servers;

        expect(yield* entriesFor(codex, ws.root)).toHaveLength(1);
        expect(servers["github"]).toEqual({ command: "gh-mcp", args: [] });
        expect(servers["cutfac-test"]?.args?.at(-1)).toBe(other);
        expect(yield* codex.text).toContain("# my servers");
      }),
  );

  it.live("registers beside another workspace that took the name while it was registering", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();
      const other = yield* anotherRoot;

      yield* codex.put("after-add.toml", cutfacTable("cutfac-test", other));
      const connection = yield* connect(codex, ws.root);
      const ours = yield* entriesFor(codex, ws.root);

      expect((yield* codex.servers)["cutfac-test"]?.args?.at(-1)).toBe(other);
      expect(ours).toEqual([[expect.stringMatching(/^cutfac-test-[0-9a-f]{6}$/), launch(ws.root)]]);
      expect(connection).toMatchObject({
        ok: true,
        detail: expect.stringContaining(ours[0]?.[0] ?? "?"),
      });
    }),
  );

  it.live("two workspaces of the same name connecting at once both end up registered", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();
      const other = yield* anotherRoot;
      const hold = `hold-add-${basename(other)}`;

      yield* codex.put(hold, "");
      const second = yield* Effect.forkChild(register(codex, other));

      yield* codex.until(`${hold}.waiting`);
      const first = yield* Effect.forkChild(register(codex, ws.root));

      yield* Effect.ignore(Effect.timeout(Fiber.await(first), "1 second"));
      yield* codex.remove(hold);
      const connections = yield* Fiber.joinAll([first, second]);
      const mine = yield* entriesFor(codex, ws.root);
      const theirs = yield* entriesFor(codex, other);

      expect(connections.map(({ ok }) => ok)).toEqual([true, true]);
      expect([mine.length, theirs.length]).toEqual([1, 1]);
      expect(mine[0]?.[0]).not.toBe(theirs[0]?.[0]);
    }),
  );

  it.live("takes turns with a connect through another Codex folder sharing the config", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();
      const other = yield* anotherRoot;
      const alias = join(codex.base, "alias", ".codex");
      const hold = `hold-add-${basename(other)}`;

      yield* codex.seed("");
      yield* fs.makeDirectory(alias, { recursive: true });
      yield* fs.symlink(join(codex.dir, "config.toml"), join(alias, "config.toml"));
      yield* codex.put(hold, "");
      const second = yield* Effect.forkChild(register(codex, other));

      yield* codex.until(`${hold}.waiting`);
      const first = yield* Effect.forkChild(register(codex, ws.root, { CODEX_HOME: alias }));

      yield* Effect.ignore(Effect.timeout(Fiber.await(first), "1 second"));
      yield* codex.remove(hold);
      yield* Fiber.joinAll([first, second]);

      expect([
        (yield* entriesFor(codex, ws.root)).length,
        (yield* entriesFor(codex, other)).length,
      ]).toEqual([1, 1]);
    }),
  );

  it.live("takes turns with another first connect while Codex makes its folder", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();
      const other = yield* anotherRoot;
      const hold = join(codex.base, `hold-add-${basename(ws.root)}`);

      yield* fs.writeFileString(hold, "");
      const first = yield* Effect.forkChild(register(codex, ws.root));

      yield* codex.until(`${hold}.waiting`);
      const second = yield* Effect.forkChild(register(codex, other));

      yield* Effect.ignore(Effect.timeout(Fiber.await(second), "1 second"));
      yield* codex.remove(hold);
      const connections = yield* Fiber.joinAll([first, second]);

      expect(connections.map(({ ok }) => ok)).toEqual([true, true]);
      expect([
        (yield* entriesFor(codex, ws.root)).length,
        (yield* entriesFor(codex, other)).length,
      ]).toEqual([1, 1]);
    }),
  );

  it.live("connects when another process makes Codex's folder while Cutfac looks for it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();
      const dir = join(yield* fs.realPath(codex.home), ".codex");
      const looks = yield* Ref.make(0);

      const madeOnSecondLook: FileSystem.FileSystem = {
        ...fs,
        readLink: (path) =>
          path !== dir
            ? fs.readLink(path)
            : Effect.flatMap(
                Ref.getAndUpdate(looks, (n) => n + 1),
                (n) =>
                  n === 1
                    ? Effect.andThen(fs.makeDirectory(dir), fs.readLink(path))
                    : fs.readLink(path),
              ),
      };

      const connection = yield* connect(codex, ws.root).pipe(
        Effect.provideService(FileSystem.FileSystem, madeOnSecondLook),
      );

      expect(connection).toMatchObject({ ok: true, detail: expect.stringContaining(dir) });
    }),
  );

  it.live(
    "doesn't take for its own an entry whose path reaches another folder through a link",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const codex = yield* fakeCodexHome();
        const at = (...parts: string[]) => join(codex.base, ...parts);
        const lookalike = `${at("shared")}/link/../clips`;

        yield* fs.makeDirectory(at("shared", "clips"), { recursive: true });
        yield* fs.writeFileString(at("shared", "clips", "cutfac.yaml"), "name: Test\n");
        yield* fs.makeDirectory(at("other", "sub"), { recursive: true });
        yield* fs.makeDirectory(at("other", "clips"));
        yield* fs.symlink("../other/sub", at("shared", "link"));
        yield* codex.seed(cutfacTable("cutfac-test", lookalike));

        yield* connect(codex, at("shared", "clips")).pipe(
          Effect.provide(Workspace.layer(at("shared", "clips"))),
        );

        expect((yield* codex.servers)["cutfac-test"]?.args?.at(-1)).toBe(lookalike);
      }),
  );

  it.live("after choosing its name again, drops every other name the config then has for it", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();
      const other = yield* anotherRoot;

      yield* codex.put(
        "after-add.toml",
        `${cutfacTable("cutfac-test", other)}\n${cutfacTable("cutfac-test-older", ws.root)}`,
      );
      yield* connect(codex, ws.root);

      expect(yield* entriesFor(codex, ws.root)).toEqual([
        [expect.stringMatching(/^cutfac-test-[0-9a-f]{6}$/), launch(ws.root)],
      ]);
    }),
  );

  it.live("refuses a CODEX_HOME that goes through a file as if it were a folder", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();

      yield* codex.seed("# mine\n");
      yield* fs.writeFileString(join(codex.home, "not-a-folder"), "");

      const connection = yield* codex
        .provide(connectCodex(launch(ws.root)), {
          CODEX_HOME: `${codex.home}/not-a-folder/../.codex`,
        })
        .pipe(Effect.provideService(TempRoots, []));

      expect(connection.ok).toBe(false);
      expect(yield* codex.text).toBe("# mine\n");
    }),
  );

  it.live("says it couldn't parse a config Codex reads but Cutfac can't, and leaves it", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();
      const dated = `started = 2001-11-30\n${cutfacTable("cutfac-old-name", ws.root)}`;

      yield* codex.seed(dated);
      const connection = yield* connect(codex, ws.root);

      expect(connection).toMatchObject({ ok: false, detail: expect.stringContaining("parse") });
      expect(yield* codex.text).toBe(dated);
    }),
  );

  it.live("registers a renamed workspace under its new name, then drops its old names", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();

      yield* codex.seed(renamed(ws.root));
      const connection = yield* connect(codex, ws.root);

      expect(connection.ok).toBe(true);
      expect(yield* codex.servers).toEqual({ "cutfac-test": launch(ws.root) });
    }),
  );

  it.live("keeps an old name that another workspace took meanwhile", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();
      const other = yield* anotherRoot;

      yield* codex.seed(cutfacTable("cutfac-old-name", ws.root));
      yield* codex.put("after-add.toml", cutfacTable("cutfac-old-name", other));
      yield* connect(codex, ws.root);

      expect((yield* codex.servers)["cutfac-old-name"]?.args?.at(-1)).toBe(other);
    }),
  );

  it.live("says which old name it couldn't remove once the new one is in", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();

      yield* codex.seed(cutfacTable("cutfac-old-name", ws.root));
      yield* codex.put("fail-remove", "");
      const connection = yield* connect(codex, ws.root);

      expect(connection).toMatchObject({
        ok: true,
        detail: expect.stringContaining("cutfac-old-name"),
      });
      expect((yield* codex.servers)["cutfac-test"]).toEqual(launch(ws.root));
    }),
  );

  it.live("keeps the old names when registering under the new one fails", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();

      yield* codex.seed(renamed(ws.root));
      yield* codex.put("fail-add", "");
      const connection = yield* connect(codex, ws.root);

      expect(connection).toMatchObject({
        ok: false,
        detail: expect.stringContaining("could not add"),
      });
      expect(yield* codex.text).toBe(renamed(ws.root));
    }),
  );
});
