#!/usr/bin/env bun
// Each command handler is an entry point: the workspace layer depends on the parsed --workspace.
// @effect-diagnostics strictEffectProvide:off
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import { Cause, Console, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import { Argument, CliError, Command, Flag } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import { version as CLI_VERSION } from "../package.json";
import { connectCommand } from "./connect.ts";
import type { CliEntry } from "./core/agents.ts";
import { COMPILED } from "./core/build.ts";
import type { codexCleanup } from "./core/codexCleanup.ts";
import { CommandFailed, describeError } from "./core/errors.ts";
import { AGENTS } from "./core/schema.ts";
import { mcpCommand } from "./mcpCommand.ts";

const lazyAppData = Layer.unwrap(Effect.promise(() => import("./plan.ts").then((m) => m.appData)));

const DEFAULT_PORT = 4317;

const DEFAULT_HOST = "127.0.0.1";

/** The compiled binary starts itself; from source, agents start `bun src/cli.ts`. */
const CLI: CliEntry = COMPILED
  ? { command: process.execPath, args: [] }
  : { command: "bun", args: [import.meta.path] };

const cliLine = [CLI.command, ...CLI.args].join(" ");

const tomlString = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

const workspaceFlag = Flag.String("workspace").pipe(
  Flag.withDescription("Workspace folder, or any folder inside it"),
  Flag.withDefault("."),
);

/** The web build next to the sources, when there is one. The packaged app passes --web-dir. */
const defaultWebDir = Effect.fn("cli.defaultWebDir")(function* () {
  if (COMPILED) return Option.none<string>();
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.join(import.meta.dir, "..", "dist", "web");

  const built = yield* fs
    .exists(path.join(dir, "index.html"))
    .pipe(Effect.orElseSucceed(() => false));

  return built ? Option.some(dir) : Option.none<string>();
});

const connectAgents = Effect.fn("cli.connectAgents")(function* () {
  const [{ mcpLaunch, connectAgent }, { Workspace }] = yield* Effect.promise(() =>
    Promise.all([import("./core/agents.ts"), import("./core/workspace.ts")]),
  );

  const ws = yield* Workspace;
  const launch = mcpLaunch(CLI, ws.root);
  yield* Console.log("\nConnecting agents:");

  for (const agent of AGENTS) {
    const connection = yield* connectAgent(agent, launch);
    yield* Console.log(`  ${connection.ok ? "✓" : "–"} ${agent.padEnd(7)} ${connection.detail}`);
  }
});

const printAgentSetup = Effect.fn("cli.printAgentSetup")(function* () {
  const [
    { mcpLaunch, SERVER_NAME, codexServerName },
    { resolveAntigravityServerName, withoutFeedback },
    { Workspace },
  ] = yield* Effect.promise(() =>
    Promise.all([
      import("./core/agents.ts"),
      import("./core/antigravity.ts"),
      import("./core/workspace.ts"),
    ]),
  );

  const ws = yield* Workspace;
  const launch = mcpLaunch(CLI, ws.root);
  const args = launch.args.map(tomlString).join(", ");

  const antigravity = yield* resolveAntigravityServerName().pipe(
    Effect.flatMap((name) =>
      Schema.encodeEffect(Schema.fromJsonString(Schema.JsonObject))({
        mcpServers: { [name]: { ...withoutFeedback(launch) } },
      }),
    ),
    Effect.catchTag("Conflict", (error) => Effect.succeed(error.message)),
    Effect.orDie,
  );

  const command = [launch.command, ...launch.args]
    .map((arg) => (/^[\w./-]+$/.test(arg) ? arg : "'" + arg.replaceAll("'", "'\\''") + "'"))
    .join(" ");

  yield* Console.log(`
Connect your agent (run inside ${ws.root}):

  Claude Code:
    claude mcp add --scope project ${SERVER_NAME} -- ${command}

  OpenCode (project):
    opencode mcp add ${SERVER_NAME} -- ${command}

  Antigravity (merge into .agents/mcp_config.json in this workspace, not your global config):
    ${antigravity}

  Codex (~/.codex/config.toml):
    [mcp_servers.${codexServerName(ws.config.name)}]
    command = ${tomlString(launch.command)}
    args = [${args}]

Then open the board:  ${cliLine} serve --workspace ${ws.root}
`);
});

const SKILL_REPORT = {
  missing: (path: string) => `Installed skill → ${path}`,
  outdated: (path: string) => `Updated skill → ${path}`,
  edited: (path: string) => `Kept your edited skill → ${path} (your agent will offer the new one)`,
  current: () => undefined,
};

/** Bring the agent skill up to date for Claude Code, Codex and OpenCode-style agents, and say what changed. */
const syncSkillCopies = Effect.fn("cli.syncSkillCopies")(function* () {
  const { syncSkill } = yield* Effect.promise(() => import("./core/skill.ts"));

  for (const { path, state } of yield* syncSkill()) {
    const line = SKILL_REPORT[state](path);

    if (line !== undefined) yield* Console.log(line);
  }
});

/** Everything a workspace needs besides cutfac.yaml: its folders and the skill. */
const scaffold = Effect.fn("cli.scaffold")(function* () {
  const { Workspace } = yield* Effect.promise(() => import("./core/workspace.ts"));
  const ws = yield* Workspace;
  const { paths } = ws.config;
  yield* Effect.forEach([paths.formats, paths.items], ws.mkdir, { discard: true });
  yield* syncSkillCopies();
});

const init = Command.make(
  "init",
  {
    dir: Argument.String("dir").pipe(
      Argument.withDescription("Folder to make into a workspace"),
      Argument.withDefault("."),
    ),
    name: Flag.String("name").pipe(
      Flag.withDescription("Workspace name (default: the folder name)"),
      Flag.optional,
    ),
    items: Flag.String("items").pipe(
      Flag.withDescription("Where content items live, relative to the workspace"),
      Flag.optional,
    ),
    connect: Flag.Boolean("connect").pipe(
      Flag.withDescription(
        "Connect Claude Code, Codex, OpenCode and Antigravity; --no-connect prints the setup instead",
      ),
      Flag.withDefault(true),
    ),
    agent: Flag.Literals("agent", AGENTS).pipe(
      Flag.withDescription("The agent requests go to unless one is picked (default: claude)"),
      Flag.optional,
    ),
  },
  Effect.fn("cli.init")(function* ({ dir, name, items, connect, agent }) {
    const [{ Workspace }, { CONFIG_FILE, initWorkspace }, { trustCreated }] = yield* Effect.promise(
      () =>
        Promise.all([
          import("./core/workspace.ts"),
          import("./core/workspaceRoot.ts"),
          import("./core/workspaceTrust.ts"),
        ]),
    );

    const path = yield* Path.Path;
    const root = path.resolve(dir);

    const created = yield* initWorkspace(root, {
      name: Option.getOrElse(name, () => path.basename(root)),
      paths: Option.match(items, { onNone: () => ({}), onSome: (folder) => ({ items: folder }) }),
      agent: Option.match(agent, { onNone: () => ({}), onSome: (one) => ({ default: one }) }),
    });

    yield* Console.log(
      created ? `Created ${path.join(root, CONFIG_FILE)}` : `${root} is already a workspace`,
    );

    yield* Effect.gen(function* () {
      // A workspace that works without the record still beats none: Claude asks on the board.
      if (created)
        yield* trustCreated().pipe(Effect.catch((error) => Console.error(error.message)));
      yield* scaffold();
      // Agents come first: everything after this is done through them.
      yield* connect ? connectAgents() : printAgentSetup();

      if (connect) yield* Console.log(`\nOpen the board:  ${cliLine} serve --workspace ${root}`);
    }).pipe(Effect.provide([lazyAppData, Workspace.layer(root)]));
  }),
).pipe(Command.withDescription("Create a workspace and connect your agents"));

/**
 * The desktop app's log for this process, `server` or `mcp`, and its error reports when the
 * person allows them; neither for the open-source CLI.
 */
const processLog = (name: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { LogDir, logToFile } = yield* Effect.promise(() => import("./core/logFile.ts"));
      const dir = yield* LogDir;

      if (Option.isNone(dir)) return Layer.empty;

      const [{ errorReports }, { appData }] = yield* Effect.promise(() =>
        Promise.all([import("./errorReports.ts"), import("./plan.ts")]),
      );

      return logToFile(name).pipe(Layer.provide(errorReports(name).pipe(Layer.provide(appData))));
    }),
  ).pipe(
    Layer.provideMerge(
      Layer.unwrap(Effect.promise(() => import("./core/logFile.ts").then((m) => m.logDir))),
    ),
  );

const serve = Command.make(
  "serve",
  {
    workspace: workspaceFlag,
    port: Flag.Int("port").pipe(
      Flag.withDescription("Port to listen on"),
      Flag.withDefault(DEFAULT_PORT),
    ),
    host: Flag.String("host").pipe(
      Flag.withDescription("Interface to listen on"),
      Flag.withDefault(DEFAULT_HOST),
    ),
    webDir: Flag.String("web-dir").pipe(
      Flag.withDescription("Built web board to serve (default: dist/web)"),
      Flag.optional,
    ),
  },
  Effect.fn("cli.serve")(function* ({ workspace, port, host, webDir }) {
    const [{ Workspace }, { serverLayer }] = yield* Effect.promise(() =>
      Promise.all([import("./core/workspace.ts"), import("./server/app.ts")]),
    );

    const path = yield* Path.Path;

    const dir = Option.isSome(webDir)
      ? Option.some(path.resolve(webDir.value))
      : yield* defaultWebDir();

    const server = serverLayer({
      port,
      hostname: host,
      cli: CLI,
      webDir: Option.getOrUndefined(dir),
    });

    return yield* Effect.gen(function* () {
      const ws = yield* Workspace;
      yield* Layer.build(server);
      // Serving is what matters here; a skill that cannot be written is for the agent to sort out.
      yield* syncSkillCopies().pipe(
        Effect.catchTag("WorkspaceError", (error) => Console.error(error.message)),
      );

      const note = Option.isSome(dir)
        ? ""
        : "  (API only — run `bun run build` or `bun run dev:web`)";

      yield* Console.log(`Cutfac · ${ws.config.name}`);
      yield* Console.log(`  workspace  ${ws.root}`);
      yield* Console.log(
        `  web        http://${host === "0.0.0.0" ? "localhost" : host}:${port}${note}`,
      );

      return yield* Effect.never;
    }).pipe(
      Effect.scoped,
      Effect.provide([lazyAppData, Workspace.layer(workspace), processLog("server")]),
    );
  }),
).pipe(Command.withDescription("Serve the web board and local API"));

const learnCommand = Command.make(
  "learn",
  {
    workspace: workspaceFlag,
    source: Argument.String("source").pipe(
      Argument.withDescription("A link, or a file or folder on this computer"),
    ),
  },
  Effect.fn("cli.learn")(function* ({ workspace, source }) {
    const [{ learn, learnInputOf }, { Workspace }] = yield* Effect.promise(() =>
      Promise.all([import("./core/learn.ts"), import("./core/workspace.ts")]),
    );

    const path = yield* Path.Path;
    const input = learnInputOf(source);

    // A path is typed relative to where the command runs, not to the workspace.
    const resolved = "path" in input ? { path: path.resolve(input.path) } : input;

    yield* Effect.gen(function* () {
      yield* Console.log(`Reading ${source} …`);
      const { learned, warnings } = yield* learn(resolved);

      yield* Console.log(`Learned ${learned.doc.title} → ${learned.dir}`);

      for (const warning of warnings) yield* Console.error(`  warning  ${warning}`);
    }).pipe(Effect.provide(Workspace.layer(workspace)));
  }),
).pipe(Command.withDescription("Learn a link, file, or folder into about.md for agents to read"));

const agentSetupCommand = Command.make(
  "agent-setup",
  {
    workspace: workspaceFlag,
    connect: Flag.Boolean("connect").pipe(
      Flag.withDescription(
        "Connect Claude Code, Codex, OpenCode and Antigravity instead of printing the commands",
      ),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("cli.agentSetup")(function* ({ workspace, connect }) {
    const { Workspace } = yield* Effect.promise(() => import("./core/workspace.ts"));

    return yield* (connect ? connectAgents() : printAgentSetup()).pipe(
      Effect.provide(Workspace.layer(workspace)),
    );
  }),
).pipe(
  Command.withDescription(
    "Connect Claude Code, Codex, OpenCode and Antigravity, or print the commands to do it yourself",
  ),
);

type CleanupResult = Effect.Success<ReturnType<typeof codexCleanup>>;

/** What happened to an entry the cleanup judged, or would, and why. */
function cleanupAction(
  apply: boolean,
  judged: CleanupResult["verdicts"][number],
  result: CleanupResult,
) {
  const { entry, remove, reason } = judged;

  if (!remove) return `kept: ${reason}`;

  if (!apply) return `would remove: ${reason}`;

  if (result.changed.includes(entry.name)) return "kept: it changed while the cleanup ran";

  const failed = result.failed.some((failure) => failure.name === entry.name);

  return `${failed ? "could not remove" : "removed"}: ${reason}`;
}

/** How many entries the cleanup removed, kept and couldn't remove, or would remove and keep. */
function cleanupSummary(apply: boolean, { verdicts, failed, changed }: CleanupResult) {
  const dead = verdicts.filter((verdict) => verdict.remove).length;
  const kept = `${verdicts.length - dead + changed.length} kept`;

  if (!apply) return `${dead} would be removed, ${kept}.`;
  const removed = `${dead - failed.length - changed.length} removed`;

  return failed.length === 0
    ? `${removed}, ${kept}.`
    : `${removed}, ${kept}, ${failed.length} could not be removed.`;
}

/** Cutfac's dead entries in the user's Codex config: listed, and removed with `--apply`. */
const codexCleanupCommand = Command.make(
  "codex-cleanup",
  {
    apply: Flag.Boolean("apply").pipe(
      Flag.withDescription("Remove them; without it, only list what would be removed"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("cli.codexCleanup")(function* ({ apply }) {
    const { codexCleanup } = yield* Effect.promise(() => import("./core/codexCleanup.ts"));
    const result = yield* codexCleanup(apply);
    const { file, verdicts, failed } = result;

    if (verdicts.length === 0) return yield* Console.log(`No entries of Cutfac's in ${file}`);
    yield* Console.log(`Cutfac's entries in ${file}:`);

    for (const judged of verdicts) {
      const { name, root } = judged.entry;
      yield* Console.log(`  ${name} → ${root}  [${cleanupAction(apply, judged, result)}]`);
    }

    for (const { name, detail } of failed) yield* Console.log(`  ${name}: ${detail}`);
    yield* Console.log(`\n${cleanupSummary(apply, result)}`);

    if (!apply && verdicts.some((verdict) => verdict.remove))
      yield* Console.log(`Run \`${cliLine} codex-cleanup --apply\` to remove them.`);

    if (failed.length > 0) {
      return yield* new CommandFailed({
        message: `Codex couldn't remove ${failed.map(({ name }) => name).join(", ")}`,
      });
    }
  }),
).pipe(
  Command.withDescription(
    "List the entries Cutfac left in ~/.codex/config.toml for workspaces that are gone; --apply removes them",
  ),
);

const READINESS = {
  ready: "ready",
  outdated: "needs an update",
  signedOut: "needs a sign-in",
  missing: "not installed",
};

/** The agent CLIs on this machine, before any workspace; the desktop app reads `--json`. */
const agents = Command.make(
  "agents",
  {
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the agents as JSON"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("cli.agents")(function* ({ json }) {
    const [{ agentSetup }, { AgentSetupJson }] = yield* Effect.promise(() =>
      Promise.all([import("./core/agentSetup.ts"), import("./core/agentReadiness.ts")]),
    );

    const setups = yield* agentSetup();

    if (json) return yield* Console.log(yield* Schema.encodeEffect(AgentSetupJson)(setups));

    for (const { agent, state, version, fix } of setups) {
      const named = version === undefined ? agent : `${agent} ${version}`;
      const line = `  ${state === "ready" ? "✓" : "–"} ${named.padEnd(16)} ${READINESS[state]}`;
      yield* Console.log(fix === undefined ? line : `${line}: ${fix}`);
    }
  }),
).pipe(
  Command.withDescription(
    "Check that Claude Code, Codex, OpenCode and Antigravity are ready to run",
  ),
);

const cutfac = Command.make("cutfac").pipe(
  Command.withDescription("Cutfac — make short-form videos with your own agent"),
  Command.withSubcommands([
    init,
    serve,
    mcpCommand.pipe(Command.provide(processLog("mcp")), Command.provide(lazyAppData)),
    connectCommand({ ...CLI, command: process.execPath }),
    learnCommand,
    agentSetupCommand,
    codexCleanupCommand,
    agents,
  ]),
);

/**
 * Command.run already renders parse errors and help. Everything else is a core error with a
 * message meant for people, or a defect worth the full cause.
 */
const report = (cause: Cause.Cause<unknown>) => {
  if (Cause.hasInterruptsOnly(cause)) return Effect.void;
  const error = Cause.findErrorOption(cause);

  if (Option.isNone(error)) return Console.error(Cause.pretty(cause));

  if (CliError.isCliError(error.value)) return Effect.void;
  const message = describeError(error.value);

  return Console.error(message);
};

Command.run(cutfac, { version: CLI_VERSION }).pipe(
  Effect.tapCause(report),
  Effect.provide([FetchHttpClient.layer, BunServices.layer]),
  BunRuntime.runMain({ disableErrorReporting: true }),
);
