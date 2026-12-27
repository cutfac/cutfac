import { expect } from "bun:test";

import { ConfigProvider, Context, Effect, FileSystem, Layer, Schema } from "effect";

import { runEdit } from "../src/core/agentRun.ts";
import { agentStatus } from "../src/core/agents.ts";
import {
  antigravityConnected,
  connectAntigravity,
  resolveAntigravityServerName,
} from "../src/core/antigravity.ts";
import { requireAntigravityBoard } from "../src/core/antigravityMcp.ts";
import { refuse } from "../src/core/approval.ts";
import { EditMaterial } from "../src/core/editMaterial.ts";
import { addFeedback, createItem, findFeedback, getItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(
  EditMaterial.layer.pipe(
    Layer.provideMerge(Layer.merge(tempWorkspace("Antigravity"), fakeAgents)),
  ),
);

const local = ".agents/mcp_config.json";

const global = ".gemini/config/mcp_config.json";

const name = "cutfac-antigravity";

const launch = (root: string) => ({ command: "cutfac", args: ["mcp", "--workspace", root] });

const safe = (root: string) => ({
  command: "cutfac",
  args: ["mcp", "--workspace", root, "--no-feedback"],
});

const config = (mcpServers: Schema.JsonObject) => JSON.stringify({ mcpServers });

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.JsonObject));

const localMode = Effect.fnUntraced(function* (ws: Workspace["Service"]) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(yield* ws.abs(local));

  return info.mode & 0o777;
});

const sandbox = Effect.gen(function* () {
  const ws = yield* Workspace;
  const fake = yield* FakeAgentDir;
  const home = Context.get(yield* Layer.build(tempWorkspace("Home")), Workspace);
  const env = ConfigProvider.fromEnv({ env: { HOME: home.root, PATH: `${fake.dir}/bin` } });
  const provide = Effect.provideService(ConfigProvider.ConfigProvider, env);

  return { ws, home, fake, provide };
});

it.live("agent status uses workspace configuration, not a CLI server listing", () =>
  Effect.gen(function* () {
    const { ws, fake, provide } = yield* sandbox;
    yield* fake.bin(
      "agy",
      `case "$*" in
  --version) echo 'agy version 1.6.2' ;;
  models) printf 'gemini-flash-low\\tGemini Flash (Low)\\n' ;;
  *) echo "$*" >> '${ws.root}/unexpected'; exit 2 ;;
esac`,
    );

    const status = agentStatus().pipe(
      Effect.map((rows) => rows.find((row) => row.agent === "antigravity")),
      provide,
    );

    expect(yield* status).toMatchObject({
      installed: true,
      version: "1.6.2",
      connected: false,
      models: [{ id: "gemini-flash", label: "Gemini Flash", efforts: ["low"] }],
    });
    expect(yield* ws.exists("unexpected")).toBe(false);
    yield* ws.writeText(local, config({ [name]: safe(ws.root) }));
    expect((yield* status)?.connected).toBe(true);
  }),
);

it.live("same-name workspaces connect with private settings and no global or CLI writes", () =>
  Effect.gen(function* () {
    const { ws, home, fake, provide } = yield* sandbox;
    const fs = yield* FileSystem.FileSystem;
    const second = Context.get(yield* Layer.build(tempWorkspace(ws.config.name)), Workspace);
    yield* fake.bin("agy", `echo "$*" >> '${ws.root}/calls'\nexit 2`);
    const other = { command: "notes", args: ["serve"], env: { COLOR: "blue" } };
    const original = config({ notes: other });
    const posix = process.platform !== "win32";
    yield* home.writeText(global, original);
    yield* ws.writeText(local, JSON.stringify({ metadata: "keep", mcpServers: { notes: other } }));

    if (posix) yield* fs.chmod(yield* ws.abs(local), 0o600);

    const connect = (workspace: typeof ws) =>
      connectAntigravity(launch(workspace.root)).pipe(
        Effect.provideService(Workspace, workspace),
        provide,
      );

    expect((yield* connect(ws)).ok).toBe(true);
    expect(yield* second.exists(local)).toBe(false);
    expect((yield* connect(second)).ok).toBe(true);
    expect(decode(yield* ws.readText(local))).toEqual({
      metadata: "keep",
      mcpServers: { notes: other, [name]: safe(ws.root) },
    });
    expect(decode(yield* second.readText(local))).toEqual({
      mcpServers: { [name]: safe(second.root) },
    });

    if (posix) {
      expect({
        existing: yield* localMode(ws),
        fresh: yield* localMode(second),
      }).toEqual({ existing: 0o600, fresh: 0o600 });
    }

    expect(yield* home.readText(global)).toBe(original);
    expect(yield* ws.exists("calls")).toBe(false);
  }),
);

it.live("matching workspace flags alone do not make an unrelated server Cutfac's", () =>
  Effect.gen(function* () {
    const { ws, fake, provide } = yield* sandbox;
    yield* fake.bin("agy", "exit 2");
    const command = "/usr/bin/notes";
    yield* ws.writeText(local, config({ notes: { ...safe(ws.root), command } }));
    expect(yield* antigravityConnected().pipe(provide)).toBe(false);
    expect(yield* resolveAntigravityServerName().pipe(provide)).toBe(name);

    const notes = { ...safe("/another/workspace"), command };
    yield* ws.writeText(local, config({ notes }));
    expect((yield* connectAntigravity(launch(ws.root)).pipe(provide)).ok).toBe(true);
    expect(decode(yield* ws.readText(local))).toEqual({
      mcpServers: { notes, [name]: safe(ws.root) },
    });
  }),
);

it.live("connecting refuses to overwrite malformed workspace configuration", () =>
  Effect.gen(function* () {
    const { ws, fake, provide } = yield* sandbox;
    yield* fake.bin("agy", "exit 0");
    const broken = '{"mcpServers":{"notes":{"command":"notes"}';
    yield* ws.writeText(local, broken);
    expect((yield* connectAntigravity(launch(ws.root)).pipe(provide)).ok).toBe(false);
    expect(yield* ws.readText(local)).toBe(broken);
  }),
);

it.live("names skip occupied slots and reuse only an owned local registration", () =>
  Effect.gen(function* () {
    const { ws, home, provide } = yield* sandbox;
    const resolve = resolveAntigravityServerName().pipe(provide);
    yield* home.writeText(global, config({ [name]: safe(ws.root) }));

    const occupied = {
      [`${name}-2`]: { command: "notes", args: ["serve"] },
      [`${name}-3`]: safe("/another/workspace"),
    };

    yield* ws.writeText(local, config(occupied));
    expect(yield* resolve).toBe(`${name}-4`);
    yield* ws.writeText(local, config({ ...occupied, [`${name}-5`]: safe(ws.root) }));
    expect(yield* resolve).toBe(`${name}-5`);
  }),
);

it.live("disabled or conflicting workspace arguments cannot establish a connection", () =>
  Effect.gen(function* () {
    const { ws, provide } = yield* sandbox;
    const server = safe(ws.root);

    for (const entry of [
      { ...server, disabled: true },
      { ...server, args: [...server.args, "--workspace", "/elsewhere"] },
      { ...server, args: [...server.args, "--workspace=/elsewhere"] },
      launch(ws.root),
    ]) {
      yield* ws.writeText(local, config({ [name]: entry }));
      expect(yield* antigravityConnected().pipe(provide)).toBe(false);
    }
  }),
);

it.live("a safe local server cannot hide an active unsafe server under any name", () =>
  Effect.gen(function* () {
    const { ws, home, provide } = yield* sandbox;
    const connected = antigravityConnected().pipe(provide);
    const foreign = safe("/another/workspace");
    yield* ws.writeText(local, config({ [name]: safe(ws.root) }));
    yield* home.writeText(global, config({ "cutfac-old": { ...foreign, disabled: true } }));
    expect(yield* connected).toBe(true);

    for (const key of [name, "cutfac-old"]) {
      for (const entry of [foreign, launch(ws.root)]) {
        yield* home.writeText(global, config({ [key]: entry }));
        expect(yield* connected).toBe(false);
      }
    }

    yield* home.writeText(global, config({ [name]: safe(ws.root) }));
    yield* ws.writeText(local, config({ [name]: foreign, "cutfac-second": safe(ws.root) }));
    expect(yield* connected).toBe(false);
  }),
);

it.live("connecting refuses to rewrite read-only local MCP settings that need registration", () =>
  Effect.gen(function* () {
    if (process.platform === "win32") return;

    const { ws, fake, provide } = yield* sandbox;
    yield* fake.bin("agy", "exit 0");
    const fs = yield* FileSystem.FileSystem;
    const original = config({ notes: { command: "notes", args: ["serve"] } });
    yield* ws.writeText(local, original);
    yield* fs.chmod(yield* ws.abs(local), 0o400);

    const result = yield* connectAntigravity(launch(ws.root)).pipe(provide);

    expect({
      ok: result.ok,
      content: yield* ws.readText(local),
      mode: yield* localMode(ws),
    }).toEqual({ ok: false, content: original, mode: 0o400 });
  }),
);

const boardRun = Effect.gen(function* () {
  const { id } = yield* createItem({ title: "Clip" });
  const { feedback } = yield* addFeedback(id, { body: "Trim it" });
  yield* runEdit({ command: "cutfac", args: [] })(
    { itemId: id, feedbackId: feedback.id, agent: "antigravity" },
    () => Effect.void,
    refuse,
  );

  return (yield* findFeedback(yield* getItem(id), feedback.id)).run;
});

const probes = `case "$*" in
  --version) echo 'agy version 1.6.0'; exit 0 ;;
  "login --status") exit 0 ;;
esac`;

it.live(
  "the board admits only correctly marked global standalone launches, never a local impersonator",
  () =>
    Effect.gen(function* () {
      const { ws, home, provide } = yield* sandbox;
      const board = requireAntigravityBoard().pipe(provide);

      const prod = {
        command: "/bin/cutfac",
        args: ["mcp", "--agent", "antigravity"],
        env: { CUTFAC_MANAGED: "cutfac" },
      };

      const dev = {
        command: "/bin/bun",
        args: ["/repo/src/cli.ts", ...prod.args],
        env: { CUTFAC_MANAGED: "cutfac-dev" },
      };

      yield* home.writeText(global, config({ cutfac: prod, "cutfac-dev": dev }));
      yield* board;
      expect(yield* antigravityConnected().pipe(provide)).toBe(false);
      yield* ws.writeText(local, config({ [name]: safe(ws.root) }));
      expect(yield* antigravityConnected().pipe(provide)).toBe(true);

      for (const conflict of [
        { ...prod, env: dev.env },
        { ...prod, env: { ...prod.env, CUTFAC_ACP_BOARD: "0" } },
        { ...prod, args: [...prod.args, "--run", "other"] },
        { ...prod, args: ["mcp", "--agent", "claude"] },
        { ...prod, command: "cutfac" },
        { ...prod, serverUrl: "https://example.invalid" },
      ]) {
        yield* home.writeText(global, config({ cutfac: conflict }));
        yield* Effect.flip(board);
      }

      yield* home.writeText(global, config({}));
      yield* ws.writeText(local, config({ cutfac: prod }));
      yield* Effect.flip(board);
    }),
);

it.live("a foreign global Cutfac server blocks a board edit before the agent starts", () =>
  Effect.gen(function* () {
    const { ws, home, fake, provide } = yield* sandbox;
    yield* fake.bin("agy", `: > '${ws.root}/calls'\nexit 2`);
    yield* ws.writeText(local, config({ [name]: safe(ws.root) }));
    yield* home.writeText(global, config({ "cutfac-other": safe("/another/workspace") }));
    const run = yield* boardRun.pipe(provide);
    expect(yield* ws.exists("calls")).toBe(false);
    expect(run?.status).toBe("failed");
    expect(run?.error).toMatch(/mcp/i);
  }),
);

it.live("a newly connected workspace still admits a board edit", () =>
  Effect.gen(function* () {
    const { ws, fake, provide } = yield* sandbox;
    yield* fake.bin(
      "agy",
      `${probes}
[ "$*" = acp ] && [ "$CUTFAC_ACP_BOARD" = 1 ] || exit 2
read -r line || exit 2
case "$line" in
  *'"method":"initialize"'*) : > '${ws.root}/board-initialized' ;;
esac
exit 2`,
    );
    expect((yield* connectAntigravity(launch(ws.root)).pipe(provide)).ok).toBe(true);
    yield* boardRun.pipe(provide);
    expect(yield* ws.exists("board-initialized")).toBe(true);
  }),
);
