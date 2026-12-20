import { expect } from "bun:test";
import { basename, join } from "node:path";

import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer } from "effect";

import { codexCleanup } from "../src/core/codexCleanup.ts";
import { TempRoots } from "../src/core/codexEntries.ts";
import { testEffect } from "./effect.ts";
import { codexTable, cutfacTable, fakeCodexHome } from "./fakeCodex.ts";
import { FakeAgentDir, fakeAgents } from "./support.ts";

const it = testEffect(Layer.merge(fakeAgents, BunServices.layer));

const CLI = join(import.meta.dir, "../src/cli.ts");

/** A Codex config with Cutfac entries in every state, the folders they point at, and the temp root. */
const registry = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-cleanup-" });
  const at = (...parts: string[]) => join(base, ...parts);
  const drive = `cutfac-${basename(base)}`;

  yield* fs.makeDirectory(at("live"));
  yield* fs.makeDirectory(at("tmp", "qa"), { recursive: true });
  yield* fs.makeDirectory(at("locked", "ws"), { recursive: true });
  yield* fs.makeDirectory(at("worktree", "src"), { recursive: true });
  yield* fs.writeFileString(at("cli.ts"), "");
  yield* fs.symlink(`/Volumes/${drive}/disconnected`, at("backup"));
  yield* fs.chmod(at("locked"), 0o000);
  yield* Effect.addFinalizer(() => Effect.ignore(fs.chmod(at("locked"), 0o755)));

  const cutfac = (name: string, root: string, cli = at("cli.ts")) =>
    codexTable(name, "bun", [cli, "mcp", "--workspace", root]);

  const config = [
    "# the user's own note",
    cutfac("cutfac-live", at("live")),
    cutfac("cutfac-gone", at("gone")),
    cutfac("content-factory-old", at("old")),
    cutfac("cutfac-qa", at("tmp", "qa")),
    cutfac("cutfac-worktree", at("live"), at("worktree", "src", "cli.ts")),
    cutfac("cutfac-deleted-tree", at("live"), at("deleted", "src", "cli.ts")),
    cutfac("cutfac-drive", `/Volumes/${drive}/videos`),
    cutfac("cutfac-drive-lowercase", `/volumes/${drive}/videos`),
    cutfac("cutfac-link", `${at("backup")}/`),
    cutfac("cutfac-link-child", at("backup", "Clips")),
    cutfac("cutfac-no-parent", at("gone-parent", "ws")),
    cutfac("cutfac-locked", at("locked", "ws")),
    cutfac("cutfac", at("gone")),
    cutfac("content-factory", at("gone")),
    codexTable("cutfac-handmade", "node", [at("gone", "server.js")]),
    codexTable("github", at("gone", "gh-mcp"), []),
  ].join("\n");

  return { config, temp: [at("tmp")] };
}).pipe(Effect.orDie);

const VERDICTS = [
  ["cutfac-live", false, "live"],
  ["cutfac-gone", true, "missing root"],
  ["content-factory-old", true, "missing root"],
  ["cutfac-qa", true, "temporary folder"],
  ["cutfac-worktree", true, "launch missing"],
  ["cutfac-deleted-tree", false, "could not check"],
  ["cutfac-drive", false, "volume not mounted"],
  ["cutfac-drive-lowercase", false, "volume not mounted"],
  ["cutfac-link", false, "could not check"],
  ["cutfac-link-child", false, "could not check"],
  ["cutfac-no-parent", false, "could not check"],
  ["cutfac-locked", false, "could not check"],
];

const cleanup = (apply: boolean) =>
  Effect.gen(function* () {
    const codex = yield* fakeCodexHome();
    const { config, temp } = yield* registry;

    yield* codex.seed(config);

    const { verdicts } = yield* codex
      .provide(codexCleanup(apply))
      .pipe(Effect.provideService(TempRoots, temp));

    return {
      config,
      text: yield* codex.text,
      servers: Object.keys(yield* codex.servers),
      verdicts: verdicts.map(({ entry, remove, reason }) => [entry.name, remove, reason]),
    };
  });

it.live("a dry run lists Cutfac's entries with what it would do and why, and changes nothing", () =>
  Effect.gen(function* () {
    const { config, text, verdicts } = yield* cleanup(false);

    expect(verdicts).toEqual(VERDICTS);
    expect(text).toBe(config);
  }),
);

it.live("applied, it removes only the entries it said it would", () =>
  Effect.gen(function* () {
    const { text, servers, verdicts } = yield* cleanup(true);
    const gone = VERDICTS.flatMap(([name, remove]) => (remove === true ? [name] : []));

    expect(verdicts).toEqual(VERDICTS);
    expect(servers.filter((name) => gone.includes(name))).toEqual([]);
    expect(servers).toContain("cutfac");
    expect(servers).toContain("content-factory");
    expect(servers).toContain("cutfac-handmade");
    expect(servers).toContain("github");
    expect(text).toContain("# the user's own note");
  }),
);

it.live("judges and removes in the config CODEX_HOME leads to through its links", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const codex = yield* fakeCodexHome();
    const at = (...parts: string[]) => join(codex.base, ...parts);
    const real = at("elsewhere", ".codex", "config.toml");

    yield* fs.makeDirectory(at("elsewhere", "sub"), { recursive: true });
    yield* fs.makeDirectory(at("elsewhere", ".codex"));
    yield* fs.makeDirectory(at(".codex"));
    yield* fs.makeDirectory(at("live"));
    yield* fs.symlink(at("elsewhere", "sub"), at("link"));
    yield* fs.writeFileString(
      at(".codex", "config.toml"),
      cutfacTable("cutfac-shared", at("gone")),
    );
    yield* fs.writeFileString(
      real,
      codexTable("cutfac-shared", "cutfac", ["mcp", "--workspace", at("live")]),
    );

    yield* codex
      .provide(codexCleanup(true), { CODEX_HOME: `${codex.base}/link/../.codex` })
      .pipe(Effect.provideService(TempRoots, []));

    expect(yield* fs.readFileString(real)).toContain("cutfac-shared");
  }),
);

it.live("leaves an entry that became live while it was removing others", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const codex = yield* fakeCodexHome();
    const at = (...parts: string[]) => join(codex.base, ...parts);

    yield* fs.makeDirectory(at("live"));
    yield* codex.seed(
      `${cutfacTable("cutfac-one", at("one"))}\n${cutfacTable("cutfac-two", at("two"))}`,
    );
    yield* codex.put("after-remove.toml", cutfacTable("cutfac-two", at("live")));

    yield* codex.provide(codexCleanup(true)).pipe(Effect.provideService(TempRoots, []));

    expect(yield* codex.servers).toEqual({
      "cutfac-two": { command: "/opt/cutfac", args: ["mcp", "--workspace", at("live")] },
    });
  }),
);

/** An entry Cutfac registered for `root` that starts `cutfac` from PATH, with no launch file. */
const byName = (name: string, root: string) =>
  codexTable(name, "cutfac", ["mcp", "--workspace", root]);

it.live("leaves an entry whose folder came back while it was removing others", () =>
  Effect.gen(function* () {
    const codex = yield* fakeCodexHome();
    const at = (...parts: string[]) => join(codex.base, ...parts);

    yield* codex.seed(`${byName("cutfac-one", at("one"))}\n${byName("cutfac-two", at("two"))}`);
    yield* codex.put("after-remove.mkdir", at("two"));

    yield* codex.provide(codexCleanup(true)).pipe(Effect.provideService(TempRoots, []));

    expect(Object.keys(yield* codex.servers)).toEqual(["cutfac-two"]);
  }),
);

it.live("removes from the config it judged, when HOME reaches it through a link", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const codex = yield* fakeCodexHome();
    const at = (...parts: string[]) => join(codex.base, ...parts);
    const handwritten = codexTable("cutfac-test", "custom-handwritten", ["stdio"]);

    yield* codex.seed(handwritten);
    yield* fs.makeDirectory(at("other", "sub"), { recursive: true });
    yield* fs.makeDirectory(at("other", ".codex"));
    yield* fs.writeFileString(
      at("other", ".codex", "config.toml"),
      byName("cutfac-test", at("gone")),
    );
    yield* fs.symlink("../other/sub", join(codex.home, "link"));

    yield* codex
      .provide(codexCleanup(true), { HOME: `${codex.home}/link/..` })
      .pipe(Effect.provideService(TempRoots, []));

    expect(yield* codex.text).toBe(handwritten);
    expect(yield* fs.readFileString(at("other", ".codex", "config.toml"))).not.toContain("cutfac");
  }),
);

it.live("the command counts an entry Codex couldn't remove and exits with an error", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;
    const codex = yield* fakeCodexHome();

    yield* codex.seed(cutfacTable("cutfac-qa", join(codex.base, "qa")));
    yield* codex.put("fail-remove", "");

    const { code, out } = yield* Effect.promise(async () => {
      const command = Bun.spawn([process.execPath, CLI, "codex-cleanup", "--apply"], {
        env: { HOME: codex.home, PATH: `${join(fakes.dir, "bin")}:/usr/bin:/bin` },
        stdout: "pipe",
        stderr: "pipe",
      });

      return { code: await command.exited, out: await new Response(command.stdout).text() };
    });

    expect(out).toContain("cutfac-qa");
    expect(out).toContain("1 could not be removed");
    expect(code).not.toBe(0);
    expect(Object.keys(yield* codex.servers)).toEqual(["cutfac-qa"]);
  }),
);
