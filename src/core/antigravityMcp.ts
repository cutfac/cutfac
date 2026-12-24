import { Effect, Option, Path, Predicate, Schema } from "effect";

import type { AgentConnection, McpLaunch } from "./agents.ts";
import { envVar } from "./env.ts";
import { Conflict } from "./errors.ts";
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

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ mcpServers: Schema.optionalKey(Schema.Record(Schema.String, Server)) }),
  ),
);

const decodeKey = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

// Bun.JSONC also accepts trailing garbage. Blank comments and trailing commas outside
// strings so a strict decoder checks the whole document and offsets still match the file.
function jsonText(text: string) {
  return text
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (token) =>
      token.startsWith("/") ? " ".repeat(token.length) : token,
    )
    .replace(/"(?:\\.|[^"\\])*"|[{[]\s*,|,(?=\s*[}\]])/g, (token) => (token === "," ? " " : token));
}

// Schema decoders only see the last value of duplicate keys. Check keys before trusting
// the config and locate the insertion point without re-encoding anyone else's settings.
function insertionPoint(text: string) {
  const scopes: Set<string>[] = [];
  const rootKeys = new Set<string>();
  const serverKeys = new Set<string>();
  let root = -1;
  let servers = -1;
  let previous = "";
  let isMap = false;

  for (const { 0: token, index } of text.matchAll(/"(?:\\.|[^"\\])*"|[{}:,]/g)) {
    if (token === "{") {
      if (scopes.length === 0) {
        root = index + 1;
        scopes.push(rootKeys);
      } else if (isMap) {
        servers = index + 1;
        scopes.push(serverKeys);
      } else scopes.push(new Set());
    } else if (token === "}") {
      scopes.pop();
    } else if (token === ":") {
      const scope = scopes.at(-1);
      const key = decodeKey(previous);

      if (
        scope === undefined ||
        Option.isNone(key) ||
        scope.has(key.value) ||
        key.value === "__proto__"
      )
        return Option.none();
      scope.add(key.value);
      isMap = scope === rootKeys && key.value === "mcpServers";
      continue;
    }

    previous = token;
    isMap = false;
  }

  if (root < 0) return Option.none();

  return Option.some({ root, servers, empty: (servers < 0 ? rootKeys : serverKeys).size === 0 });
}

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
  const json = jsonText(text);
  const config = decode(json);

  if (Option.isNone(config)) return yield* invalid(file);
  const point = insertionPoint(json);

  if (Option.isNone(point)) return yield* invalid(file);
  const servers = config.value.mcpServers ?? {};

  if (point.value.servers >= 0 !== (config.value.mcpServers !== undefined)) {
    return yield* invalid(file);
  }

  return { file, source, text, point: point.value, servers };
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

      if (name === SERVER_NAME || (known(name, server) && !safe(server, state.ws.root))) {
        return yield* new Conflict({
          message: `Disable or remove conflicting Cutfac MCP servers in ${file}, then reconnect Antigravity in this workspace. Reserve “cutfac” for the board; persistent servers need one --workspace for this folder, --no-feedback and no --run.`,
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
  const { point, text } = local;
  const addMap = point.servers < 0;
  const offset = addMap ? point.root : point.servers;
  const entry = { [name]: { command: server.command, args: server.args } };
  const member = JSON.stringify(addMap ? { mcpServers: entry } : entry, null, 2).slice(1, -2);
  const after = text.slice(offset);
  const comma = point.empty ? "\n" : ",";

  return `${text.slice(0, offset)}${member}${comma}${after}`;
}

const register = Effect.fnUntraced(function* (launch: McpLaunch) {
  const state = yield* checked;
  const { ws, local } = state;
  const server = withoutFeedback(launch);

  if (!safe(server, ws.root)) return yield* invalid(LOCAL);

  if (owned(state) !== undefined) return;
  const text = insert(local, serverName(state), server);

  if (Option.isNone(decode(jsonText(text))) || new TextEncoder().encode(text).length > LIMIT) {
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
