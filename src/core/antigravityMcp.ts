import { Effect, Option, Path, Predicate, Schema } from "effect";

import type { AgentConnection, McpLaunch } from "./agents.ts";
import { envVar } from "./env.ts";
import { Conflict } from "./errors.ts";
import { managedLaunch } from "./globalEntry.ts";
import { insertJson, readJson } from "./globalJson.ts";
import { which } from "./process.ts";
import {
  LEGACY_SERVER_NAME,
  SERVER_NAME,
  codexServerName,
  isCodexEntryName,
} from "./serverNames.ts";
import { Workspace } from "./workspace.ts";

const LOCAL = ".agents/mcp_config.json";

const GLOBAL = "~/.gemini/config/mcp_config.json";

const LIMIT = 4 * 1024 * 1024;

export const antigravityServerName = codexServerName;

export function withoutFeedback(launch: McpLaunch): McpLaunch {
  return launch.args.includes("--no-feedback")
    ? launch
    : { ...launch, args: [...launch.args, "--no-feedback"] };
}

const Server = Schema.Struct({
  command: Schema.optionalKey(Schema.String),
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  disabled: Schema.optionalKey(Schema.Boolean),
  env: Schema.optionalKey(Schema.JsonObject),
});

type Server = typeof Server.Type;

const validConfig = Schema.is(
  Schema.Struct({ mcpServers: Schema.optionalKey(Schema.Record(Schema.String, Server)) }),
);

const invalid = (file: string) =>
  new Conflict({
    message: `Cannot safely read Antigravity MCP settings in ${file}. Check permissions and use a valid JSON object with unique keys.`,
  });

const readText = Effect.fnUntraced(function* (file: string) {
  const ws = yield* Workspace;
  const bytes = yield* ws.peekBytes(file, LIMIT + 1);

  if (bytes.length > LIMIT) return yield* invalid(LOCAL);

  return yield* Effect.try(() => new TextDecoder("utf-8", { fatal: true }).decode(bytes));
});

const localText = Effect.gen(function* () {
  const ws = yield* Workspace;

  if (!(yield* ws.exists(LOCAL))) return Option.none<string>();

  return Option.some(yield* readText(yield* ws.regularFile(LOCAL)));
});

const globalText = Effect.gen(function* () {
  const home = yield* envVar("HOME");

  const path = yield* Path.Path;

  if (Option.isNone(home) || !path.isAbsolute(home.value)) return yield* invalid(GLOBAL);
  const file = path.join(home.value, ".gemini", "config", "mcp_config.json");

  return yield* readText(file).pipe(
    Effect.asSome,
    Effect.catchTag("WorkspaceError", (error) =>
      error.message.endsWith("(NotFound)")
        ? Effect.succeed(Option.none<string>())
        : Effect.fail(error),
    ),
  );
});

const readConfig = Effect.fnUntraced(function* (file: typeof LOCAL | typeof GLOBAL) {
  const source = yield* (file === LOCAL ? localText : globalText).pipe(
    Effect.mapError(() => invalid(file)),
  );

  const text = Option.getOrElse(source, () => "{}");
  const json = readJson(text, true);

  if (Option.isNone(json)) return yield* invalid(file);
  const config = json.value.document;

  if (!validConfig(config)) return yield* invalid(file);
  const servers = config.mcpServers ?? {};

  return { file, source, text, json: json.value, servers };
});

type Config = Effect.Success<ReturnType<typeof readConfig>>;

const configs = Effect.gen(function* () {
  const ws = yield* Workspace;
  const global = yield* readConfig(GLOBAL);
  const local = yield* readConfig(LOCAL);

  return { ws, global, local };
});

const cutfac = /(?:^|[/\\])(?:cutfac|content-factory)(?:\.exe)?$/i;

const sourceCli = /(?:^|[/\\])src[/\\]cli\.ts$/;

const bun = /(?:^|[/\\])bun(?:\.exe)?$/i;

function known(name: string, server: Server) {
  const args = server.args ?? [];
  const named = name === SERVER_NAME || name === LEGACY_SERVER_NAME || isCodexEntryName(name);
  const mcp = args.indexOf("mcp");
  const entry = args[mcp - 1] ?? "";

  return (
    cutfac.test(server.command ?? "") ||
    cutfac.test(entry) ||
    sourceCli.test(entry) ||
    (named && (mcp >= 0 || args.some((arg) => /^--(?:workspace|no-feedback|run)(?:=|$)/.test(arg))))
  );
}

function safe(server: Server, root: string) {
  if (server.env?.["CUTFAC_ACP_BOARD"] !== undefined) return false;
  const command = server.command ?? "";
  const args = server.args ?? [];
  const start = bun.test(command) && sourceCli.test(args[0] ?? "") ? 1 : 0;

  if (args[start] !== "mcp" || (start === 0 && !cutfac.test(command))) return false;
  const options = args.slice(start + 1);
  const feedback = options.indexOf("--no-feedback");

  if (feedback < 0 || (feedback !== 0 && feedback !== options.length - 1)) return false;
  options.splice(feedback, 1);

  return (
    (options.length === 2 && options[0] === "--workspace" && options[1] === root) ||
    (options.length === 1 && options[0] === `--workspace=${root}`)
  );
}

function owned({ ws, local, global }: Effect.Success<typeof configs>) {
  return Object.entries(local.servers).find(
    ([name, server]) =>
      !Object.hasOwn(global.servers, name) && server.disabled !== true && safe(server, ws.root),
  )?.[0];
}

function serverName(state: Effect.Success<typeof configs>) {
  const existing = owned(state);

  if (existing !== undefined) return existing;
  const base = antigravityServerName(state.ws.config.name);

  for (let suffix = 1; ; suffix++) {
    const name = suffix === 1 ? base : `${base}-${suffix}`;

    if (!Object.hasOwn(state.global.servers, name) && !Object.hasOwn(state.local.servers, name)) {
      return name;
    }
  }
}

export const resolveAntigravityServerName = Effect.fn("antigravity.serverName")(function* () {
  return serverName(yield* configs);
});

const checked = Effect.gen(function* () {
  const state = yield* configs;

  // Antigravity can retain a running server even when another source uses the same name.
  for (const { file, servers } of [state.global, state.local]) {
    for (const [name, server] of Object.entries(servers)) {
      if (server.disabled === true) continue;

      if (
        file === GLOBAL &&
        (name === "cutfac" || name === "cutfac-dev") &&
        Option.isSome(managedLaunch("antigravity", name, server))
      )
        continue;

      if (name === SERVER_NAME || (known(name, server) && !safe(server, state.ws.root))) {
        return yield* new Conflict({
          message: `Disable or remove conflicting Cutfac MCP servers in ${file}, then reconnect Antigravity in this workspace. Only a managed global entry may use “cutfac”; workspace servers need one --workspace for this folder, --no-feedback and no --run.`,
        });
      }
    }
  }

  return state;
});

export const requireAntigravityBoard = Effect.fn("antigravity.requireBoard")(function* () {
  yield* checked;
});

export const antigravityConnected = Effect.fn("antigravity.connected")(function* () {
  return yield* checked.pipe(
    Effect.map((state) => owned(state) !== undefined),
    Effect.orElseSucceed(() => false),
  );
});

function insert(local: Config, name: string, server: McpLaunch) {
  const { json } = local;
  const map = json.root.members.get("mcpServers");
  const parent = map === undefined ? undefined : json.objects.get(map.start);
  const entry = { command: server.command, args: server.args };

  return parent !== undefined
    ? insertJson(json, parent, name, entry)
    : insertJson(json, json.root, "mcpServers", { [name]: entry });
}

const register = Effect.fnUntraced(function* (launch: McpLaunch) {
  const state = yield* checked;
  const { ws, local } = state;
  const server = withoutFeedback(launch);

  if (!safe(server, ws.root)) return yield* invalid(LOCAL);

  if (owned(state) !== undefined) return;
  const text = insert(local, serverName(state), server);

  const parsed = readJson(text, true);

  if (
    Option.isNone(parsed) ||
    !validConfig(parsed.value.document) ||
    new TextEncoder().encode(text).length > LIMIT
  ) {
    return yield* invalid(LOCAL);
  }

  yield* ws.safeDirectory(".agents");

  if (Option.isNone(local.source)) {
    if (!(yield* ws.claimFile(LOCAL, text, "private"))) return yield* invalid(LOCAL);
  } else {
    if ((yield* readText(yield* ws.regularFile(LOCAL))) !== local.text)
      return yield* invalid(LOCAL);
    yield* ws.replacePrivateText(LOCAL, text);
  }

  if (!(yield* antigravityConnected())) return yield* invalid(LOCAL);
});

export const connectAntigravity = Effect.fn("antigravity.connect")(function* (launch: McpLaunch) {
  const agent = "antigravity" as const;

  if (Option.isNone(yield* which("agy"))) {
    return { agent, ok: false, detail: "Antigravity CLI not found" };
  }

  const ws = yield* Workspace;

  return yield* ws.exclusive(LOCAL, register(launch)).pipe(
    Effect.match({
      onSuccess: (): AgentConnection => ({ agent, ok: true, detail: `${LOCAL} → Antigravity` }),
      onFailure: (error): AgentConnection => ({
        agent,
        ok: false,
        detail: Predicate.isTagged(error, "Conflict") ? error.message : invalid(LOCAL).message,
      }),
    }),
  );
});
