import { Effect, Option, Schema } from "effect";

import type { McpLaunch } from "./agents.ts";
import { sameLaunch } from "./codexConfig.ts";
import { WorkspaceError } from "./errors.ts";
import { jsonEditor, readJson } from "./globalJson.ts";
import { tomlEditor } from "./globalToml.ts";
import type { AgentName } from "./schema.ts";

type Name = "cutfac" | "cutfac-dev";

interface Request {
  readonly agent: AgentName;
  readonly name: Name;
  readonly launch: McpLaunch;
  readonly action: "status" | "on" | "off" | "auto";
  readonly text: string;
}

const marker = Schema.Struct({ CUTFAC_MANAGED: Schema.String });

const flags = {
  enabled: Schema.optionalKey(Schema.Boolean),
  disabled: Schema.optionalKey(Schema.Boolean),
};

const stdio = Schema.decodeUnknownOption(
  Schema.Struct({
    ...flags,
    type: Schema.optionalKey(Schema.Literal("stdio")),
    command: Schema.String,
    args: Schema.Array(Schema.String),
    env: marker,
  }),
  { onExcessProperty: "error" },
);

const local = Schema.decodeUnknownOption(
  Schema.Struct({
    ...flags,
    type: Schema.Literal("local"),
    command: Schema.Array(Schema.String),
    environment: marker,
  }),
  { onExcessProperty: "error" },
);

type Server = Option.Option.Value<ReturnType<typeof local> | ReturnType<typeof stdio>>;

function absoluteFile(path: string) {
  if (path.includes("\0")) return false;

  return process.platform === "win32"
    ? /^[A-Za-z]:[/\\]/.test(path) && !/[/\\]$/.test(path)
    : path.startsWith("/") && !path.endsWith("/");
}

const sourceCli = process.platform === "win32" ? /[/\\]src[/\\]cli\.ts$/ : /\/src\/cli\.ts$/;

export function managedLaunch(agent: AgentName, name: Name, value: Schema.JsonObject) {
  const entry: Option.Option<Server> = agent === "opencode" ? local(value) : stdio(value);

  if (Option.isNone(entry)) return Option.none();
  const server = entry.value;
  const command = server.type === "local" ? server.command[0] : server.command;
  const args = server.type === "local" ? server.command.slice(1) : server.args;
  const env = server.type === "local" ? server.environment : server.env;

  if (env.CUTFAC_MANAGED !== name || command === undefined || !absoluteFile(command))
    return Option.none();
  const [mcp, flag, label] = args.slice(-3);

  if (mcp !== "mcp" || flag !== "--agent" || label !== agent) return Option.none();

  const source = args[0] ?? "";

  if (args.length !== 3 && !(args.length === 4 && absoluteFile(source) && sourceCli.test(source)))
    return Option.none();

  return Option.some({ command, args, enabled: server.enabled, disabled: server.disabled });
}

function registration({ agent, name, launch }: Request): Schema.JsonObject {
  const env = { CUTFAC_MANAGED: name };

  return agent === "opencode"
    ? { type: "local", command: [launch.command, ...launch.args], environment: env }
    : { command: launch.command, args: launch.args, env };
}

const legacyServers = Schema.is(
  Schema.Struct({ servers: Schema.Struct({ type: Schema.Literals(["local", "remote"]) }) }),
);

function open({ agent, name, text }: Request) {
  if (agent === "codex") return tomlEditor(text, name);

  if (agent !== "opencode") return jsonEditor(text, agent !== "claude", ["mcpServers"], name);
  const parsed = readJson(text, true);

  if (Option.isNone(parsed)) return Option.none();
  const { root, objects, document } = parsed.value;
  const mcp = root.members.get("mcp");

  // OpenCode merges direct legacy entries with the map, unless "servers" is itself a server.
  if (
    mcp !== undefined &&
    (objects.get(mcp.start)?.members.has(name) === true || legacyServers(document["mcp"]))
  )
    return Option.none();

  return jsonEditor(text, true, ["mcp", "servers"], name);
}

function edit(request: Request) {
  const { agent, name, text, action, launch } = request;
  const file = open(request);

  if (Option.isNone(file)) return Option.none();
  const editor = file.value;
  const target = registration(request);

  if (Option.isNone(managedLaunch(agent, name, target))) return Option.none();
  const current = Option.flatMap(editor.entry, (value) => managedLaunch(agent, name, value));

  if (Option.isSome(editor.entry) && Option.isNone(current)) return Option.none();

  const disabled =
    Option.isSome(current) && (current.value.disabled === true || current.value.enabled === false);

  const connected = Option.isSome(current) && !disabled && sameLaunch(current.value, launch);

  if (
    action === "status" ||
    (action === "auto" && disabled) ||
    (action === "off" ? Option.isNone(current) : connected)
  )
    return Option.some({ text, connected });

  const fields: Record<string, Schema.Json> = {};

  if (Option.isSome(current)) {
    const old = current.value;

    if (old.disabled === true) fields["disabled"] = false;

    if (old.enabled === false) fields["enabled"] = true;

    if (agent === "opencode") {
      if (!sameLaunch(old, launch)) fields["command"] = [launch.command, ...launch.args];
    } else {
      if (old.command !== launch.command) fields["command"] = launch.command;

      if (!sameLaunch({ ...old, command: launch.command }, launch)) fields["args"] = launch.args;
    }
  }

  const result =
    action === "off"
      ? editor.remove()
      : Option.isSome(current)
        ? editor.update(fields)
        : Option.some(editor.insert(target));

  if (Option.isNone(result)) return Option.none();
  const after = open({ ...request, text: result.value });

  if (Option.isNone(after)) return Option.none();

  if (action === "off") {
    return Option.isNone(after.value.entry)
      ? Option.some({ text: result.value, connected: false })
      : Option.none();
  }

  const verified = Option.flatMap(after.value.entry, (value) => managedLaunch(agent, name, value));

  if (
    Option.isNone(verified) ||
    verified.value.disabled === true ||
    verified.value.enabled === false ||
    !sameLaunch(verified.value, launch)
  )
    return Option.none();

  return Option.some({ text: result.value, connected: true });
}

export const editGlobalEntry = Effect.fn("editGlobalEntry")(function* (
  request: Request,
): Effect.fn.Return<{ readonly text: string; readonly connected: boolean }, WorkspaceError> {
  const conflict = () =>
    new WorkspaceError({
      message: `Check the ${request.agent} config syntax and move or remove any conflicting “${request.name}” registration before reconnecting.`,
    });

  const result = yield* Effect.try({ try: () => edit(request), catch: conflict });

  if (Option.isNone(result)) return yield* conflict();

  return result.value;
});
