import { expect } from "bun:test";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { Effect, FileSystem, Layer } from "effect";

import { runEdit } from "../src/core/agentRun.ts";
import type { CliEntry } from "../src/core/agents.ts";
import { refuse } from "../src/core/approval.ts";
import { EditMaterial } from "../src/core/editMaterial.ts";
import { addFeedback, createItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { cutfacTable, fakeCodexHome } from "./fakeCodex.ts";
import { FakeAgentDir, codexAppServer, codexItem, fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(
  EditMaterial.layer.pipe(Layer.provideMerge(Layer.merge(tempWorkspace("Clips"), fakeAgents))),
);

interface Setup {
  /** The user's Codex config, for this workspace's root. */
  readonly config: (root: string) => string;
  /** The workspace's own `.codex/config.toml`, which Codex lays over the user's. */
  readonly project?: (root: string) => string;
  readonly cli?: CliEntry;
}

/** What a board run gives Codex: its `-c` settings, and the HOME `codex app-server` ran with. */
const runSettings = ({ config, project, cli }: Setup) =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const fakes = yield* FakeAgentDir;
    const fs = yield* FileSystem.FileSystem;
    const reply = codexItem({ type: "agentMessage", text: "Trimmed." });

    const codex = yield* fakeCodexHome(
      `printf '%s' "$HOME" > "${fakes.calls}/home"\n${codexAppServer(fakes.calls, reply)}`,
    );

    yield* codex.seed(config(ws.root));

    if (project !== undefined) yield* ws.writeText(".codex/config.toml", project(ws.root));
    const { id } = yield* createItem({ title: "Clip" });
    const { feedback } = yield* addFeedback(id, { body: "Trim it" });

    yield* codex.provide(
      runEdit(cli)(
        { itemId: id, feedbackId: feedback.id, agent: "codex" },
        () => Effect.void,
        refuse,
      ),
    );

    const args = (yield* fs.readFileString(join(fakes.calls, "args"))).split("\0");

    return {
      root: ws.root,
      settings: args.flatMap((arg, i) => (args[i - 1] === "-c" ? [arg] : [])),
      home: yield* fs.readFileString(join(fakes.calls, "home")),
      codexHome: codex.home,
    };
  });

it.live("the fake codex runs every command with the sandbox's HOME", () =>
  Effect.gen(function* () {
    const { home, codexHome } = yield* runSettings({ config: () => "" });

    expect(home).toBe(codexHome);
  }),
);

it.live("a run without the CLI switches off another workspace's server of the same name", () =>
  Effect.gen(function* () {
    const { settings } = yield* runSettings({
      config: () => cutfacTable("cutfac-clips", "/elsewhere"),
    });

    expect(settings).toContain("mcp_servers.cutfac-clips.enabled=false");
    expect(settings.some((entry) => entry.includes("default_tools_approval_mode"))).toBe(false);
  }),
);

it.live("a run without the CLI uses the server registered for this root, whatever its name", () =>
  Effect.gen(function* () {
    const { settings } = yield* runSettings({
      config: (root) =>
        `${cutfacTable("cutfac-clips", "/elsewhere")}\n${cutfacTable("cutfac-clips-0a1b2c", root)}`,
    });

    expect(settings).toContain("mcp_servers.cutfac-clips.enabled=false");
    expect(settings).toContain(
      'mcp_servers.cutfac-clips-0a1b2c.default_tools_approval_mode="approve"',
    );
  }),
);

it.live("a run without the CLI doesn't use its name when the project points it elsewhere", () =>
  Effect.gen(function* () {
    const { settings } = yield* runSettings({
      config: (root) => cutfacTable("cutfac-clips", root),
      project: () => cutfacTable("cutfac-clips", "/elsewhere"),
    });

    expect(settings).toContain("mcp_servers.cutfac-clips.enabled=false");
    expect(settings.some((entry) => entry.includes("default_tools_approval_mode"))).toBe(false);
  }),
);

it.live("a run with the CLI starts its server under a name of its own beside the user's", () =>
  Effect.gen(function* () {
    const { settings } = yield* runSettings({
      config: () => '[mcp_servers.cutfac-clips]\nurl = "https://example.com/mcp"\n',
      cli: { command: "/opt/cutfac", args: [] },
    });

    const launched = settings.flatMap((entry) =>
      entry.endsWith('.command="/opt/cutfac"') ? [entry] : [],
    );

    expect(launched).toEqual([
      expect.stringMatching(/^mcp_servers\.cutfac-clips-[0-9a-f]{6}\.command="\/opt\/cutfac"$/),
    ]);
    expect(settings).toContain("mcp_servers.cutfac-clips.enabled=false");
  }),
);

const urlTable = (name: string) => `[mcp_servers.${name}]\nurl = "https://example.com/mcp"\n`;

/** The name a run with the CLI starts its own server under. */
const launchedName = (settings: ReadonlyArray<string>) =>
  settings.flatMap((entry) => {
    const name = /^mcp_servers\.(.+)\.command="\/opt\/cutfac"$/.exec(entry)?.[1];

    return name === undefined ? [] : [name];
  });

/** The six hex digits Cutfac marks `root`'s server name with. */
const markOf = (root: string) =>
  createHash("sha256").update(realpathSync(root)).digest("hex").slice(0, 6);

it.live("a run with the CLI doesn't take a name the project's own config uses", () =>
  Effect.gen(function* () {
    const { root, settings } = yield* runSettings({
      config: () => "",
      project: () => urlTable("cutfac-clips"),
      cli: { command: "/opt/cutfac", args: [] },
    });

    expect(launchedName(settings)).toEqual([`cutfac-clips-${markOf(root)}`]);
  }),
);

it.live("a run with the CLI goes on past its marked name when that is taken too", () =>
  Effect.gen(function* () {
    const { root, settings } = yield* runSettings({
      config: (dir) => urlTable(`cutfac-clips-${markOf(dir)}`),
      project: () => urlTable("cutfac-clips"),
      cli: { command: "/opt/cutfac", args: [] },
    });

    expect(launchedName(settings)).toEqual([`cutfac-clips-${markOf(root)}-run`]);
  }),
);

it.live("a run with the CLI doesn't take a server whose path only looks like its root", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const ws = yield* Workspace;
    const other = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-other-" });
    const link = join(dirname(ws.root), `link-${basename(other)}`);
    const lookalike = `${link}/../${basename(ws.root)}`;

    yield* fs.makeDirectory(join(other, "sub"));
    yield* fs.makeDirectory(join(other, basename(ws.root)));
    yield* fs.symlink(join(other, "sub"), link);
    yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(link)));

    const { root, settings } = yield* runSettings({
      config: () => "",
      project: () => cutfacTable("cutfac-clips", lookalike),
      cli: { command: "/opt/cutfac", args: [] },
    });

    expect(launchedName(settings)).toEqual([`cutfac-clips-${markOf(root)}`]);
  }),
);
