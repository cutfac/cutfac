import { Effect, Option, Schema } from "effect";

import { claudeConfiguredModel, codexConfiguredModel } from "./agentConfig.ts";
import { type AgentUpdate, type OutdatedAgent, probeAgentVersion } from "./agentVersion.ts";
import { antigravityConnected, antigravityModels, connectAntigravity } from "./antigravity.ts";
import { registerCodex, registeredName } from "./codexEntries.ts";
import { listsRegistered } from "./codexRuns.ts";
import { WorkspaceError } from "./errors.ts";
import { type CodexListed, type CodexTransport, codexServers } from "./mcpServers.ts";
import {
  type AgentModels,
  NO_MODELS,
  claudeCatalog,
  claudeChoices,
  codexDefaultModel,
  codexModels,
} from "./models.ts";
import { connectOpenCode, openCodeConnected, openCodeModels } from "./openCode.ts";
import { which } from "./process.ts";
import type { RunToken } from "./runOwnership.ts";
import { type AgentName, agentBinary } from "./schema.ts";
import { LEGACY_SERVER_NAME, SERVER_NAME, codexServerName } from "./serverNames.ts";
import { Workspace } from "./workspace.ts";

/** How to start this CLI: `bun src/cli.ts` from source, or the compiled binary on its own. */
export interface CliEntry {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

export interface McpLaunch {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

export interface AgentConnection {
  readonly agent: AgentName;
  readonly ok: boolean;
  readonly detail: string;
}

/** Whether the agent can run here, and the models the board may offer it. */
export interface AgentStatus extends AgentModels {
  readonly agent: AgentName;
  readonly installed: boolean;
  readonly connected: boolean;
  /** The release the CLI reports, when it does. */
  readonly version?: string | undefined;
  /** Set when that release is older than Cutfac supports, with how to update it. */
  readonly outdated?: OutdatedAgent | undefined;
  /** Set when a newer release is out than the installed one, with how to update it. */
  readonly updateAvailable?: AgentUpdate | undefined;
}

export { LEGACY_SERVER_NAME, SERVER_NAME, codexServerName } from "./serverNames.ts";

/** Claude Code's `--allowedTools` entry for every tool this server offers. */
export const CLAUDE_MCP_TOOLS = `mcp__${SERVER_NAME}`;

/** Claude Code's name for one of this server's tools. */
export const claudeMcpTool = (name: string) => `${CLAUDE_MCP_TOOLS}__${name}`;

/** The MCP tools that only read the workspace: all an agent may call before the user allows more. */
export const MCP_READ_TOOLS = [
  "workspace_overview",
  "list_items",
  "get_item",
  "get_planning",
  "preview_variant_merge",
  "verify_item",
  "list_open_feedback",
  "list_formats",
  "get_format",
  "check_format",
  "get_skill",
] as const;

/** The MCP tools that write to the workspace or reach the network. */
export const MCP_WRITE_TOOLS = [
  "learn",
  "update_brief",
  "create_item",
  "update_item",
  "add_video_reference",
  "import_local_media",
  "update_planning",
  "create_film_row",
  "undo_item",
  "redo_item",
  "review_media",
  "check_style_frames",
  "compose",
  "render",
  "resolve_feedback",
  "save_variant",
  "pick_variant",
  "merge_variant",
  "restore_edit",
  "save_format",
  "send_feedback_to_cutfac",
] as const;

/**
 * The MCP tools that send what the user has to see and agree to first. A run from the board asks
 * the board for them each time; an import, which runs with no one to ask, declines them.
 */
export const MCP_USER_ONLY_TOOLS = ["send_feedback_to_cutfac"] as const satisfies ReadonlyArray<
  (typeof MCP_WRITE_TOOLS)[number]
>;

const MCP_FILE = ".mcp.json";

/** How an agent should start this workspace's MCP server. */
export const mcpLaunch = (
  cli: CliEntry,
  root: string,
  run?: RunToken,
  options?: { readonly noFeedback?: boolean },
): McpLaunch => ({
  command: cli.command,
  args: [
    ...cli.args,
    "mcp",
    "--workspace",
    root,
    ...(run === undefined ? [] : ["--run", JSON.stringify(run)]),
    ...(options?.noFeedback === true ? ["--no-feedback"] : []),
  ],
});

const McpFile = Schema.fromJsonString(Schema.JsonObject, { space: 2 });

const decodeMcpFile = Schema.decodeUnknownEffect(McpFile);

const encodeMcpFile = (file: Schema.JsonObject) =>
  Schema.encodeEffect(McpFile)(file).pipe(
    Effect.mapError(
      (error) => new WorkspaceError({ message: `Could not encode ${MCP_FILE}: ${error.message}` }),
    ),
  );

const decodeServers = Schema.decodeUnknownOption(Schema.JsonObject);

const EMPTY: Schema.JsonObject = {};

/** `.mcp.json` as it is, or an empty object when the workspace has none. */
const readMcpFile = Effect.fn("agents.readMcpFile")(function* () {
  const ws = yield* Workspace;

  if (!(yield* ws.exists(MCP_FILE))) return EMPTY;
  const text = yield* ws.readText(MCP_FILE);

  return yield* decodeMcpFile(text).pipe(
    Effect.mapError(
      (error) =>
        new WorkspaceError({ message: `${MCP_FILE} is not a JSON object: ${error.message}` }),
    ),
  );
});

const serversOf = (file: Schema.JsonObject) =>
  Option.getOrElse(decodeServers(file["mcpServers"]), () => EMPTY);

const LaunchArgs = Schema.Struct({ args: Schema.Array(Schema.String) });

const decodeLaunchArgs = Schema.decodeUnknownOption(LaunchArgs);

/**
 * Whether a server's launch `args` start the MCP server for `root`. A workspace copied or moved
 * elsewhere keeps an entry for its old root, which would act on the wrong files.
 */
export const targetsRoot = (args: ReadonlyArray<string>, root: string) =>
  args.some((arg, i) => arg === "--workspace" && args[i + 1] === root);

/** `file` with this server's entry set to `launch`, and the one from before the rename gone. */
const withOurServer = (file: Schema.JsonObject, launch: McpLaunch): Schema.JsonObject => ({
  ...file,
  mcpServers: {
    ...Object.fromEntries(
      Object.entries(serversOf(file)).filter(([name]) => name !== LEGACY_SERVER_NAME),
    ),
    [SERVER_NAME]: { command: launch.command, args: launch.args },
  },
});

/** This workspace's entry in `file`, when it starts the server for `root`. */
const ourEntry = (file: Schema.JsonObject, root: string) => {
  const entry = serversOf(file)[SERVER_NAME];

  return Option.exists(decodeLaunchArgs(entry), ({ args }) => targetsRoot(args, root))
    ? entry
    : undefined;
};

/**
 * Claude's `--mcp-config`, as a JSON string, with `server` as this workspace's, and `others` the
 * user turned on for runs.
 */
export const ourMcpConfig = (server: McpLaunch | Schema.Json, others: Schema.JsonObject = EMPTY) =>
  JSON.stringify({ mcpServers: { ...others, [SERVER_NAME]: server } });

/** Claude's `--mcp-config` with only the servers the user turned on, or none without any. */
const othersMcpConfig = (others: Schema.JsonObject) =>
  Object.keys(others).length === 0 ? undefined : JSON.stringify({ mcpServers: others });

/**
 * Claude's `--mcp-config` for a run: this workspace's server, started for `launch`'s root, or
 * without it, as `.mcp.json` has it when that starts the server for this root; and `others`, the
 * servers the user turned on for runs. The run loads no other server, so none the user or the
 * workspace set up can act for it unasked.
 */
export const runMcpConfig = Effect.fn("agents.runMcpConfig")(function* (
  launch: McpLaunch | undefined,
  others: Schema.JsonObject = EMPTY,
) {
  if (launch !== undefined) return ourMcpConfig(launch, others);

  const ws = yield* Workspace;
  const entry = ourEntry(yield* readMcpFile().pipe(Effect.orElseSucceed(() => EMPTY)), ws.root);

  if (entry !== undefined) return ourMcpConfig(entry, others);

  return othersMcpConfig(others);
});

/**
 * Claude Code reads project-scoped servers from .mcp.json at the workspace root, so connecting
 * never touches global config. Other servers and keys in the file are kept, except the entry this
 * server had under its name from before the rename.
 */
export const connectClaude = Effect.fn("agents.connectClaude")(function* (launch: McpLaunch) {
  const ws = yield* Workspace;
  const current = yield* readMcpFile();

  const text = yield* encodeMcpFile(withOurServer(current, launch));

  yield* ws.writeText(MCP_FILE, `${text}\n`);

  const connection: AgentConnection = {
    agent: "claude",
    ok: true,
    detail: `${MCP_FILE} → open Claude Code in ${ws.root} and approve the "${SERVER_NAME}" server`,
  };

  return connection;
});

/** A TOML key: bare when it can be, quoted otherwise. */
const tomlKey = (name: string) => (/^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name));

/** Where Codex's config keeps the MCP server `name`. */
export const codexServerKey = (name: string) => `mcp_servers.${tomlKey(name)}`;

/**
 * The Codex config entries for a run's own server `name`: its tools called without asking, but for
 * those the user has to agree to, which Codex asks the board about first.
 */
const codexOursForRun = (name: string) => [
  `${codexServerKey(name)}.default_tools_approval_mode="approve"`,
  ...MCP_USER_ONLY_TOOLS.map(
    (tool) => `${codexServerKey(name)}.tools.${tool}.approval_mode="prompt"`,
  ),
];

/**
 * Codex config entries for a headless run: the server `name` started with `launch`, whatever the
 * user config says, as a run's own server.
 */
export const codexServerLaunch = (name: string, launch: McpLaunch) => [
  `${codexServerKey(name)}.command=${JSON.stringify(launch.command)}`,
  `${codexServerKey(name)}.args=${JSON.stringify(launch.args)}`,
  ...codexOursForRun(name),
];

/**
 * What a switched-off server launches instead, by the kind Codex listed. A plugin's server has no
 * entry in the user's config, and an entry with no launch stops Codex from starting, so switching
 * one off gives it a whole entry. Codex never starts or reaches a server that is off.
 */
const CODEX_STAND_INS: Record<CodexTransport, string> = {
  stdio: 'command="false"',
  streamable_http: 'url="http://127.0.0.1:9"',
};

/** The Codex config entries that switch off the server Codex `listed`. */
function codexServerOff({ name, transport }: CodexListed): string[] {
  const key = codexServerKey(name);
  const standIn = transport === undefined ? [] : [`${key}.${CODEX_STAND_INS[transport]}`];

  return [`${key}.enabled=false`, ...standIn];
}

/**
 * Codex config entries that keep a run on this workspace's server, `ours`, and the ones the user
 * turned on for runs, `kept`, out of the servers Codex `listed`. Every other server is switched
 * off, plugins' too, and apps with the connectors they bring, so nothing the user or another
 * workspace set up can act for the run unasked, and ours calls its tools without asking, but for
 * those the user has to agree to. Plugins stay on for their skills. With
 * `launch`, ours is started for this root; without it, ours is used as registered, and with none
 * registered for this root, every server is off.
 */
export function codexRunServers(
  ours: string,
  launch: McpLaunch | undefined,
  listed: ReadonlyArray<CodexListed>,
  kept?: ReadonlyArray<string>,
): string[];
export function codexRunServers(
  ours: string | undefined,
  launch: undefined,
  listed: ReadonlyArray<CodexListed>,
  kept?: ReadonlyArray<string>,
): string[];
export function codexRunServers(
  ours: string | undefined,
  launch: McpLaunch | undefined,
  listed: ReadonlyArray<CodexListed>,
  kept: ReadonlyArray<string> = [],
): string[] {
  const others = [
    "features.apps=false",
    ...listed.flatMap((server) =>
      !server.enabled || server.name === ours || kept.includes(server.name)
        ? []
        : codexServerOff(server),
    ),
  ];

  if (ours === undefined) return others;

  if (launch !== undefined) return [...others, ...codexServerLaunch(ours, launch)];

  // An entry with no command stops Codex from starting, so ours is narrowed only when registered.
  return listed.some((server) => server.name === ours)
    ? [...others, ...codexOursForRun(ours)]
    : others;
}

/**
 * Codex only reads MCP servers from its user config, so register through its own CLI instead of
 * editing ~/.codex/config.toml by hand, under a name of this workspace's own.
 */
export const connectCodex = Effect.fn("agents.connectCodex")(function* (launch: McpLaunch) {
  const ws = yield* Workspace;
  const codex = yield* which("codex");

  if (Option.isNone(codex)) {
    const missing: AgentConnection = {
      agent: "codex",
      ok: false,
      detail: "codex CLI not found on PATH",
    };

    return missing;
  }

  return yield* registerCodex(codex.value, launch, ws.root, codexServerName(ws.config.name));
});

/**
 * Whether Codex has a server Cutfac registered for `root`. When Cutfac can't read the config, as
 * one with a date in it, it goes by the servers Codex lists, with the same rules.
 */
const codexRegistered = (bin: string, root: string, preferred: string) =>
  registeredName(root, preferred).pipe(
    Effect.map(Option.isSome),
    Effect.catchTag("WorkspaceError", () =>
      codexServers(bin).pipe(
        Effect.flatMap((listed) => listsRegistered(root, listed)),
        Effect.orElseSucceed(() => false),
      ),
    ),
  );

const connectors = {
  claude: connectClaude,
  codex: connectCodex,
  opencode: connectOpenCode,
  antigravity: (launch: McpLaunch) => connectAntigravity(launch),
};

export const connectAgent = (agent: AgentName, launch: McpLaunch) => connectors[agent](launch);

/**
 * Whether each supported agent CLI is installed and already pointed at this workspace, and the
 * models it can run. An entry for another root, as in a copied workspace, is not connected, so
 * connecting again fixes it.
 */
const NOT_INSTALLED: Pick<AgentStatus, "version" | "outdated" | "updateAvailable"> = {
  version: undefined,
  outdated: undefined,
  updateAvailable: undefined,
};

export const agentStatus = Effect.fn("agents.agentStatus")(function* () {
  const ws = yield* Workspace;

  const claudeConnected = yield* readMcpFile().pipe(
    Effect.map((file) => ourEntry(file, ws.root) !== undefined),
    Effect.orElseSucceed(() => false),
  );

  const claude = yield* which("claude");
  const codex = yield* which("codex");
  const openCode = yield* which("opencode");
  const antigravity = yield* which(agentBinary("antigravity"));

  const antigravityStatus = Option.match(antigravity, {
    onNone: () => Effect.succeed([false, NO_MODELS, NOT_INSTALLED] as const),
    onSome: (bin) =>
      Effect.all(
        [antigravityConnected(), antigravityModels(bin), probeAgentVersion("antigravity", bin)],
        {
          concurrency: "unbounded",
        },
      ),
  });

  const openCodeStatus = Option.match(openCode, {
    onNone: () => Effect.succeed([false, NO_MODELS, NOT_INSTALLED] as const),
    onSome: (bin) =>
      Effect.all([openCodeConnected, openCodeModels(bin), probeAgentVersion("opencode", bin)], {
        concurrency: "unbounded",
      }),
  });

  const claudeStatus = Option.match(claude, {
    onNone: () => Effect.succeed([NO_MODELS, NOT_INSTALLED] as const),
    onSome: (bin) =>
      Effect.all(
        [
          Effect.zipWith(claudeCatalog(bin), claudeConfiguredModel(), claudeChoices, {
            concurrent: true,
          }),
          probeAgentVersion("claude", bin),
        ],
        { concurrency: "unbounded" },
      ),
  });

  const codexStatus = Option.match(codex, {
    onNone: () => Effect.succeed([false, NO_MODELS, NOT_INSTALLED] as const),
    onSome: (bin) =>
      Effect.all(
        [
          codexRegistered(bin, ws.root, codexServerName(ws.config.name)),
          Effect.zipWith(codexModels(bin), codexConfiguredModel(), (offers, configured) => ({
            ...offers,
            defaultModel: codexDefaultModel(offers, configured),
          })),
          probeAgentVersion("codex", bin),
        ],
        { concurrency: "unbounded" },
      ),
  });

  const [
    [claudeOffers, claudeProbe],
    [codexConnected, codexOffers, codexProbe],
    [ocConnected, ocOffers, ocProbe],
    [agConnected, agOffers, agProbe],
  ] = yield* Effect.all([claudeStatus, codexStatus, openCodeStatus, antigravityStatus], {
    concurrency: "unbounded",
  });

  const status: ReadonlyArray<AgentStatus> = [
    {
      agent: "claude",
      installed: Option.isSome(claude),
      connected: claudeConnected,
      ...claudeProbe,
      ...claudeOffers,
    },
    {
      agent: "codex",
      installed: Option.isSome(codex),
      connected: codexConnected,
      ...codexProbe,
      ...codexOffers,
    },
    {
      agent: "opencode",
      installed: Option.isSome(openCode),
      connected: ocConnected,
      ...ocProbe,
      ...ocOffers,
    },
    {
      agent: "antigravity",
      installed: Option.isSome(antigravity),
      connected: agConnected,
      ...agProbe,
      ...agOffers,
    },
  ];

  return status;
});
