import { Clock, Effect, FileSystem, Option, Path, Schema } from "effect";

import { AppData, readAppFile, writeAppFile } from "./appData.ts";
import { withLockPath } from "./codexLock.ts";
import { WorkspaceError } from "./errors.ts";
import { byteLength } from "./fileName.ts";
import { AgentName } from "./schema.ts";

export const EXTERNAL_ACCESS_FILE = "external-access.json";

export const EXTERNAL_ACCESS_LOCK = "external-access.lock";

export const APPROVAL_REQUIRED_CODE = "approval_required";

const printable = Schema.isPattern(/^[^\p{Cc}\p{Cs}]+$/u);

export const clientKeySchema = Schema.String.check(
  printable,
  Schema.isMaxLength(160),
  Schema.isPattern(/\S/),
);

export const clientLabelSchema = Schema.String.check(
  printable,
  Schema.isMaxLength(128),
  Schema.isPattern(/\S/),
);

export const ApprovedClient = Schema.Struct({
  key: clientKeySchema,
  label: clientLabelSchema,
  agent: Schema.optionalKey(AgentName),
  approvedAt: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  source: Schema.Literals(["preapproved", "user"]),
});

export type ApprovedClient = typeof ApprovedClient.Type;

export const ExternalAccessState = Schema.Struct({
  externalAccessEnabled: Schema.Boolean,
  approvedClients: Schema.Array(ApprovedClient),
});

export type ExternalAccessState = typeof ExternalAccessState.Type;

export const defaultExternalAccessState: ExternalAccessState = {
  externalAccessEnabled: true,
  approvedClients: [],
};

export const ExternalAccessSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  approvedClients: Schema.Array(ApprovedClient),
});

export type ExternalAccessSnapshot = typeof ExternalAccessSnapshot.Type;

export const ControlOperation = Schema.Literals([
  "state",
  "show",
  "presence",
  "list_workspaces",
  "switch_workspace",
]);

export const ApprovalPrompt = Schema.Struct({
  id: Schema.String.check(Schema.isUUID(4)),
  clientKey: clientKeySchema,
  label: clientLabelSchema,
  version: Schema.optionalKey(clientLabelSchema),
  operation: ControlOperation,
});

export type ApprovalPrompt = typeof ApprovalPrompt.Type;

export const ApprovalDecision = Schema.Struct({
  id: Schema.String.check(Schema.isUUID(4)),
  allow: Schema.Boolean,
});

export type ApprovalDecision = typeof ApprovalDecision.Type;

export interface ClientIdentityInput {
  readonly agent?: string | undefined;
  readonly client?: { readonly name: string; readonly version?: string | undefined } | undefined;
}

export interface NormalizedClient {
  readonly key: string;
  readonly label: string;
  readonly agent: Option.Option<AgentName>;
  readonly version: Option.Option<string>;
}

export function normalizeKnownAgent(raw: string): Option.Option<AgentName> {
  switch (
    raw
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, " ")
  ) {
    case "claude":
    case "claude code":
    case "claudecode":
      return Option.some("claude");
    case "codex":
    case "openai codex":
    case "codex cli":
      return Option.some("codex");
    case "opencode":
    case "open code":
      return Option.some("opencode");
    case "antigravity":
    case "anti gravity":
      return Option.some("antigravity");
    default:
      return Option.none();
  }
}

const labels: Readonly<Record<AgentName, string>> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

export const knownAgentLabel = (agent: AgentName): string => labels[agent];

const truncate = (text: string, limit: number) =>
  text
    .slice(0, limit)
    .replace(/\p{Cs}$/u, "")
    .trimEnd();

const clean = (raw: string | undefined) =>
  Option.fromUndefinedOr(raw).pipe(
    Option.map((text) =>
      truncate(
        text.replace(/[\p{Cc}\p{Cs}]/gu, (char) => (/\s/.test(char) ? " " : "")).trim(),
        128,
      ),
    ),
    Option.filter((text) => text.length > 0),
  );

export function normalizeControlClient(input: ClientIdentityInput): NormalizedClient {
  const agent = clean(input.agent);
  const name = clean(input.client?.name);
  const version = clean(input.client?.version);

  const known = Option.orElse(Option.flatMap(agent, normalizeKnownAgent), () =>
    Option.flatMap(name, normalizeKnownAgent),
  );

  if (Option.isSome(known)) {
    return { key: known.value, label: knownAgentLabel(known.value), agent: known, version };
  }

  const source = Option.orElse(agent, () => name);

  if (Option.isNone(source)) {
    return { key: "unknown", label: "Unknown agent", agent: Option.none(), version };
  }

  return {
    key: truncate(`client:${source.value.toLowerCase().replace(/\s+/g, " ")}`, 160),
    label: Option.getOrElse(name, () => source.value),
    agent: Option.none(),
    version,
  };
}

export const toExternalAccessSnapshot = (state: ExternalAccessState): ExternalAccessSnapshot => ({
  enabled: state.externalAccessEnabled,
  approvedClients: state.approvedClients,
});

export const isClientApproved = (state: ExternalAccessState, client: NormalizedClient): boolean =>
  state.approvedClients.some(({ key }) => key === client.key);

export const withExternalAccessEnabled = (
  state: ExternalAccessState,
  enabled: boolean,
): ExternalAccessState => ({ ...state, externalAccessEnabled: enabled });

export function withApprovedClient(
  state: ExternalAccessState,
  client: NormalizedClient,
  source: ApprovedClient["source"],
  now: number,
): ExternalAccessState {
  const existing = state.approvedClients.find(({ key }) => key === client.key);

  if (existing !== undefined && (existing.source === "user" || existing.source === source))
    return state;

  const base = {
    key: client.key,
    label: client.label,
    approvedAt: now,
    source,
  };

  const approval = Option.isSome(client.agent) ? { ...base, agent: client.agent.value } : base;

  return {
    ...state,
    approvedClients:
      existing === undefined
        ? [...state.approvedClients, approval]
        : state.approvedClients.map((entry) => (entry.key === client.key ? approval : entry)),
  };
}

export const withPreapprovedAgents = (
  state: ExternalAccessState,
  agents: readonly AgentName[],
  now: number,
): ExternalAccessState =>
  agents.reduce(
    (current, agent) =>
      withApprovedClient(current, normalizeControlClient({ agent }), "preapproved", now),
    state,
  );

export const withoutPreapprovedAgents = (
  state: ExternalAccessState,
  agents: readonly AgentName[],
): ExternalAccessState => ({
  ...state,
  approvedClients: state.approvedClients.filter(
    (entry) => entry.source !== "preapproved" || !agents.some((agent) => entry.key === agent),
  ),
});

export const withoutApprovedClient = (
  state: ExternalAccessState,
  clientKey: string,
): ExternalAccessState => ({
  ...state,
  approvedClients: state.approvedClients.filter(({ key }) => key !== clientKey),
});

const accessJson = Schema.fromJsonString(ExternalAccessState, { space: 2 });

const strict = { onExcessProperty: "error" } as const;

const limit = 4 * 1024 * 1024;

const invalid = () =>
  new WorkspaceError({ message: `Check the settings in ${EXTERNAL_ACCESS_FILE}.` });

export const readExternalAccess = Effect.gen(function* () {
  const dir = yield* AppData;

  if (Option.isNone(dir)) return defaultExternalAccessState;

  const path = yield* Path.Path;
  const text = yield* readAppFile(path.join(dir.value, EXTERNAL_ACCESS_FILE), limit + 1);

  if (Option.isNone(text)) return defaultExternalAccessState;

  if (byteLength(text.value) > limit) return yield* invalid();

  return yield* Schema.decodeEffect(accessJson, strict)(text.value).pipe(Effect.mapError(invalid));
});

export const updateExternalAccess = Effect.fn("updateExternalAccess")(function* (
  transform: (current: ExternalAccessState, now: number) => ExternalAccessState,
) {
  const dir = yield* AppData;

  if (Option.isNone(dir)) {
    return yield* new WorkspaceError({ message: "Cutfac app data is unavailable." });
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(dir.value, EXTERNAL_ACCESS_FILE);
  const lock = path.join(dir.value, EXTERNAL_ACCESS_LOCK);

  yield* fs
    .makeDirectory(dir.value, { recursive: true, mode: 0o700 })
    .pipe(
      Effect.mapError(
        () => new WorkspaceError({ message: `Check write permissions for ${file}.` }),
      ),
    );

  const update = Effect.gen(function* () {
    const next = transform(yield* readExternalAccess, yield* Clock.currentTimeMillis);

    const json = yield* Schema.encodeEffect(
      accessJson,
      strict,
    )(next).pipe(Effect.mapError(invalid));

    const text = `${json}\n`;

    if (byteLength(text) > limit) return yield* invalid();
    yield* writeAppFile(file, text);

    return next;
  });

  return yield* withLockPath(lock, file, update).pipe(
    Effect.catchTag("CodexConfigBusy", ({ message }) =>
      Effect.fail(new WorkspaceError({ message })),
    ),
  );
});

export const setExternalAccessEnabled = (enabled: boolean) =>
  updateExternalAccess((state) => withExternalAccessEnabled(state, enabled));

export const approveExternalClient = (client: NormalizedClient, source: ApprovedClient["source"]) =>
  updateExternalAccess((state, now) => withApprovedClient(state, client, source, now));

export const preapproveExternalAgents = (
  agents: readonly AgentName[],
  options?: { readonly enableIfOff?: boolean; readonly revokeOffAgents?: readonly AgentName[] },
) =>
  updateExternalAccess((state, now) => {
    const retained = withoutPreapprovedAgents(state, options?.revokeOffAgents ?? []);
    const next = withPreapprovedAgents(retained, agents, now);

    return options?.enableIfOff === true ? withExternalAccessEnabled(next, true) : next;
  });

export const revokeExternalClient = (clientKey: string) =>
  updateExternalAccess((state) => withoutApprovedClient(state, clientKey));
