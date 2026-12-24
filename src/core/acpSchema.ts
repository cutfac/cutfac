import { Option, Schema } from "effect";

import { APP_VERSION } from "./build.ts";

export const ACP_PROTOCOL_VERSION = 1;

export const ACP_MAX_INLINE_FILE_BYTES = 10 * 1024 * 1024;

export const ACP_MAX_INLINE_TOTAL_BYTES = 30 * 1024 * 1024;

export type AcpId = string | number;

export const decodeAcpId = Schema.decodeUnknownOption(Schema.Union([Schema.String, Schema.Finite]));

const nullable = <S extends Schema.Constraint>(schema: S) => Schema.optional(Schema.NullOr(schema));

const optionalText = nullable(Schema.String);

const capability = nullable(Schema.JsonObject);

const AuthMethod = Schema.Struct({
  id: Schema.String,
  type: optionalText,
  name: optionalText,
  description: optionalText,
});

export type AcpAuthMethod = typeof AuthMethod.Type;

export const decodeAuthMethod = Schema.decodeUnknownOption(AuthMethod);

const PromptCapabilities = Schema.Struct({
  image: nullable(Schema.Boolean),
  audio: nullable(Schema.Boolean),
  embeddedContext: nullable(Schema.Boolean),
});

export type AcpPromptCapabilities = typeof PromptCapabilities.Type;

export const decodePromptCapabilities = Schema.decodeUnknownOption(PromptCapabilities);

const SessionCapabilities = Schema.Struct({
  resume: capability,
  close: capability,
  fork: capability,
  list: capability,
  additionalDirectories: capability,
});

export type AcpSessionCapabilities = typeof SessionCapabilities.Type;

export const decodeSessionCapabilities = Schema.decodeUnknownOption(SessionCapabilities);

const AgentCapabilities = Schema.Struct({
  loadSession: nullable(Schema.Boolean),
  promptCapabilities: nullable(PromptCapabilities),
  sessionCapabilities: nullable(SessionCapabilities),
  mcpCapabilities: capability,
  auth: capability,
});

export type AcpAgentCapabilities = typeof AgentCapabilities.Type;

export const decodeAgentCapabilities = Schema.decodeUnknownOption(AgentCapabilities);

const InitializeResult = Schema.Struct({
  protocolVersion: Schema.Finite,
  agentCapabilities: nullable(AgentCapabilities),
  authMethods: nullable(Schema.Array(AuthMethod)),
  agentInfo: nullable(Schema.Struct({ name: optionalText, version: optionalText })),
});

export type AcpInitializeResult = typeof InitializeResult.Type;

export const decodeInitializeResult = Schema.decodeUnknownOption(InitializeResult);

const ConfigOption = Schema.Struct({
  id: Schema.String,
  category: optionalText,
  name: optionalText,
  type: nullable(Schema.Literal("select")),
  currentValue: optionalText,
  options: nullable(Schema.Array(Schema.Unknown)),
});

export type AcpConfigOption = typeof ConfigOption.Type;

export const decodeConfigOption = Schema.decodeUnknownOption(ConfigOption);

const decodeEntry = Schema.decodeUnknownOption(
  Schema.Struct({ value: optionalText, options: nullable(Schema.Array(Schema.Unknown)) }),
);

export function configOptionValues(option: AcpConfigOption): ReadonlyArray<string> | undefined {
  return option.options?.flatMap((entry) => {
    const decoded = Option.getOrUndefined(decodeEntry(entry));

    if (decoded?.value != null) return [decoded.value];

    return (decoded?.options ?? []).flatMap(
      (item) => Option.getOrUndefined(decodeEntry(item))?.value ?? [],
    );
  });
}

const configOptions = nullable(Schema.Array(Schema.JsonObject));

export const decodeSetConfigOptionResult = Schema.decodeUnknownOption(
  Schema.Struct({ configOptions }),
);

const SessionResult = Schema.Struct({
  sessionId: optionalText,
  configOptions,
  modes: nullable(
    Schema.Struct({
      currentModeId: optionalText,
      availableModes: nullable(
        Schema.Array(Schema.Struct({ id: Schema.String, name: optionalText })),
      ),
    }),
  ),
  models: nullable(
    Schema.Struct({
      currentModelId: optionalText,
      availableModels: nullable(
        Schema.Array(Schema.Struct({ modelId: Schema.String, name: optionalText })),
      ),
    }),
  ),
});

export type AcpSessionResult = typeof SessionResult.Type;

export const decodeSessionResult = Schema.decodeUnknownOption(SessionResult);

const InlineImage = Schema.Struct({
  file: Schema.String,
  mimeType: Schema.String,
  data: Schema.String,
});

export type AcpInlineImage = typeof InlineImage.Type;

export interface AcpPreparedImages {
  readonly files: ReadonlyArray<string>;
  readonly inline: ReadonlyMap<string, AcpInlineImage>;
}

export const decodeInlineImage = Schema.decodeUnknownOption(InlineImage);

const pairs = Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String }));

const McpServer = Schema.Union([
  Schema.Struct({
    name: Schema.String,
    command: Schema.String,
    args: Schema.Array(Schema.String),
    env: pairs,
  }),
  Schema.Struct({
    type: Schema.Literal("http"),
    name: Schema.String,
    url: Schema.String,
    headers: Schema.optional(pairs),
  }),
]);

export type AcpMcpServer = typeof McpServer.Type;

export const decodeMcpServer = Schema.decodeUnknownOption(McpServer);

const Locations = Schema.Array(
  Schema.Struct({ path: Schema.String, line: nullable(Schema.Finite) }),
);

export const decodeLocations = Schema.decodeUnknownOption(Locations);

const McpIdentifier = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]{1,64}$/));

const decodeMcpIdentifier = Schema.decodeUnknownOption(McpIdentifier);

const MCP_TARGET_PAIRS = [
  ["ServerName", "ToolName"],
  ["serverName", "toolName"],
  ["server_name", "tool_name"],
  ["server", "tool"],
] as const;

export type McpTargetResult =
  | {
      readonly status: "valid";
      readonly label: string;
      readonly keys: readonly [string, string];
    }
  | { readonly status: "missing" }
  | { readonly status: "partial" | "conflicting" | "invalid"; readonly keys: readonly string[] };

export function inspectMcpTarget(raw: Schema.JsonObject): McpTargetResult {
  const matches = MCP_TARGET_PAIRS.filter(
    ([server, tool]) => Object.hasOwn(raw, server) || Object.hasOwn(raw, tool),
  );

  if (matches.length === 0) return { status: "missing" };

  const keys = matches.flatMap(([server, tool]) => [
    ...(Object.hasOwn(raw, server) ? [server] : []),
    ...(Object.hasOwn(raw, tool) ? [tool] : []),
  ]);

  if (matches.length > 1) return { status: "conflicting", keys };
  const pair = matches[0];

  if (pair === undefined) return { status: "missing" };
  const [serverKey, toolKey] = pair;

  if (!Object.hasOwn(raw, serverKey) || !Object.hasOwn(raw, toolKey))
    return { status: "partial", keys };

  const server = decodeMcpIdentifier(raw[serverKey]);
  const tool = decodeMcpIdentifier(raw[toolKey]);

  if (Option.isSome(server) && Option.isSome(tool))
    return {
      status: "valid",
      label: `${server.value} / ${tool.value}`,
      keys: [serverKey, toolKey],
    };

  return { status: "invalid", keys: [serverKey, toolKey] };
}

export function hasMcpInputSignal(raw: Schema.JsonObject): boolean {
  return (
    inspectMcpTarget(raw).status !== "missing" ||
    Object.hasOwn(raw, "Arguments") ||
    Object.hasOwn(raw, "arguments")
  );
}

export function mcpTarget(raw: Schema.JsonObject, previous?: string): Option.Option<string> {
  const result = inspectMcpTarget(raw);

  switch (result.status) {
    case "missing":
      return Option.fromNullishOr(previous);
    case "valid":
      return Option.some(result.label);
    default:
      return Option.none();
  }
}

export const decodePermissionParams = Schema.decodeUnknownOption(
  Schema.Struct({
    toolCall: Schema.Struct({
      toolCallId: optionalText,
      title: optionalText,
      name: optionalText,
      kind: optionalText,
      rawInput: Schema.optional(Schema.Json),
      locations: nullable(Locations),
    }),
    options: Schema.Array(
      Schema.Struct({ optionId: Schema.String, kind: Schema.String, name: optionalText }),
    ),
  }),
);

export function acpRequest(
  id: number,
  method: string,
  params: Readonly<Record<string, Schema.Json | undefined>>,
): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
}

export function acpResult(id: AcpId, value: Schema.JsonObject): string {
  return JSON.stringify({ jsonrpc: "2.0", id, result: value }) + "\n";
}

export function acpError(id: AcpId, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n";
}

export function acpInitializeLine(id = 1): string {
  return acpRequest(id, "initialize", {
    protocolVersion: ACP_PROTOCOL_VERSION,
    clientInfo: { name: "cutfac", version: APP_VERSION },
    clientCapabilities: { elicitation: { form: {} } },
  });
}
