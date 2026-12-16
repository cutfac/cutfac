import { Effect, Option, Path, Schema } from "effect";

import type { AgentConnection, McpLaunch } from "./agents.ts";
import { AppData } from "./appData.ts";
import { fromJsoncString } from "./configText.ts";
import { envVar } from "./env.ts";
import { type AgentModels, NO_MODELS } from "./models.ts";
import { run, which } from "./process.ts";
import { ModelName } from "./schema.ts";
import { Workspace } from "./workspace.ts";

export const openCodeEnv = Effect.gen(function* () {
  const path = yield* Path.Path;
  const data = yield* AppData;
  const home = yield* envVar("HOME");

  const config = Option.orElse(data, () =>
    Option.map(home, (dir) => path.join(dir, ".config", "cutfac")),
  );

  return {
    OPENCODE_CONFIG_DIR: Option.getOrUndefined(
      Option.map(config, (dir) => path.join(dir, "opencode")),
    ),
    OPENCODE_CONFIG_PROJECT_DISABLE: "1",
    OPENCODE_CONFIG: undefined,
    OPENCODE_CONFIG_CONTENT: undefined,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
  };
});

const decodeModel = Schema.decodeUnknownOption(ModelName);

const free = (id: string) => Number(id.startsWith("opencode/") && id.endsWith("-free"));

const modelWords = new Map([
  ["deepseek", "DeepSeek"],
  ["minimax", "MiniMax"],
  ["mimo", "MiMo"],
  ["gpt", "GPT"],
  ["vl", "VL"],
]);

function modelLabel(id: string) {
  const [provider, model, nested] = id.split("/");

  if (
    nested !== undefined ||
    model === undefined ||
    (provider !== "opencode" && provider !== "opencode-go")
  )
    return id;

  const title = model
    .split("-")
    .map((word) => modelWords.get(word) ?? word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

  return provider === "opencode-go" ? title + " · Go" : title;
}

export function parseOpenCodeModels(stdout: string): AgentModels {
  const ids = new Set(stdout.split(/\r?\n/).map((line) => line.trim()));

  const models = [...ids].flatMap((id) =>
    id.includes("/") && Option.isSome(decodeModel(id))
      ? [{ id, label: modelLabel(id), efforts: [] }]
      : [],
  );

  return { models: models.toSorted((a, b) => free(b.id) - free(a.id)), efforts: [] };
}

export const openCodeModels = Effect.fn("openCode.models")(function* (bin: string) {
  const env = yield* openCodeEnv;

  return yield* run(bin, ["models", "--standalone"], { env }).pipe(
    Effect.map((r) => (r.code === 0 ? parseOpenCodeModels(r.stdout) : NO_MODELS)),
    Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.succeed(NO_MODELS) }),
    Effect.orElseSucceed(() => NO_MODELS),
  );
});

const decodeProject = Schema.decodeUnknownOption(
  fromJsoncString(
    Schema.Struct({
      mcp: Schema.Struct({
        servers: Schema.Struct({
          cutfac: Schema.Struct({
            type: Schema.Literal("local"),
            command: Schema.Array(Schema.String),
            disabled: Schema.optional(Schema.Boolean),
          }),
        }),
      }),
    }),
  ),
);

const projectFile = Effect.gen(function* () {
  const ws = yield* Workspace;

  for (const file of [
    "opencode.json",
    "opencode.jsonc",
    ".opencode/opencode.json",
    ".opencode/opencode.jsonc",
  ]) {
    if (yield* ws.exists(file)) return file;
  }

  return "opencode.json";
});

export const openCodeConnected = Effect.gen(function* () {
  const ws = yield* Workspace;
  const file = yield* projectFile;
  const config = decodeProject(yield* ws.readText(file));

  return Option.exists(config, ({ mcp }) => {
    const { command, disabled } = mcp.servers.cutfac;

    return (
      disabled !== true &&
      command.some((arg, i) => arg === "--workspace" && command[i + 1] === ws.root)
    );
  });
}).pipe(Effect.orElseSucceed(() => false));

export const connectOpenCode = Effect.fn("openCode.connect")(function* (launch: McpLaunch) {
  const ws = yield* Workspace;
  const bin = yield* which("opencode");
  const agent = "opencode" as const;

  if (Option.isNone(bin)) return { agent, ok: false, detail: "OpenCode CLI not found" };
  const file = yield* projectFile;
  yield* ws.abs(file);

  const result = yield* run(
    bin.value,
    ["mcp", "add", "cutfac", "--", launch.command, ...launch.args],
    { cwd: ws.root },
  );

  const ok = result.code === 0 && (yield* openCodeConnected);

  return {
    agent,
    ok,
    detail: ok
      ? `${file} → OpenCode`
      : result.stderr.trim() === ""
        ? `Could not connect OpenCode in ${file}`
        : result.stderr.trim(),
  } satisfies AgentConnection;
});
