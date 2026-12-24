import { Effect, Option, Schema } from "effect";

import { acpMcpServers, acpReader } from "./acp.ts";
import { type AcpAuthMethod, acpInitializeLine } from "./acpSchema.ts";
import type { AgentInvocation, InvocationOptions } from "./agentCommand.ts";
import type { PermissionMode } from "./agentPermissions.ts";
import { SIGN_IN_COMMAND } from "./agentReadiness.ts";
import { type AgentRelease, detectAgentRelease, outdatedAgent } from "./agentVersion.ts";
import { withoutFeedback } from "./antigravityMcp.ts";
import { envVar } from "./env.ts";
import { type AgentModels, NO_MODELS } from "./models.ts";
import { run as runCli } from "./process.ts";
import { ModelName } from "./schema.ts";

export {
  antigravityConnected,
  antigravityServerName,
  connectAntigravity,
  requireAntigravityBoard,
  resolveAntigravityServerName,
  withoutFeedback,
} from "./antigravityMcp.ts";

const EFFORT_SUFFIXES = ["none", "low", "medium", "high", "extra", "xhigh", "max"] as const;

const decodeModel = Schema.decodeUnknownOption(ModelName);

export function parseAntigravityModels(stdout: string): AgentModels {
  const entries = new Map<string, { label: string; efforts: Set<string> }>();

  for (const line of stdout.split(/\r?\n/)) {
    const [model, display, extra] = line.split("\t").map((part) => part.trim());

    if (model === undefined || display === undefined || extra !== undefined) continue;

    const suffix = EFFORT_SUFFIXES.find((level) => model.endsWith(`-${level}`));
    const base = decodeModel(suffix !== undefined ? model.slice(0, -suffix.length - 1) : model);

    if (Option.isNone(base)) continue;

    const displayedEffort = /\(([a-z]+)\)$/i.exec(display)?.[1]?.toLowerCase();

    const label =
      displayedEffort !== undefined &&
      (displayedEffort === suffix || (suffix === "xhigh" && displayedEffort === "extra"))
        ? display.slice(0, -displayedEffort.length - 2).trimEnd()
        : display;

    if (label === "") continue;

    const entry = entries.get(base.value) ?? { label, efforts: new Set<string>() };

    if (suffix !== undefined) entry.efforts.add(suffix);
    entries.set(base.value, entry);
  }

  const models = Array.from(entries, ([id, { label, efforts }]) => ({
    id,
    label,
    efforts: EFFORT_SUFFIXES.filter((level) => efforts.has(level)),
  }));

  return { models, efforts: [] };
}

export const antigravityModels = Effect.fn("antigravity.models")(function* (bin: string) {
  return yield* runCli(bin, ["models"]).pipe(
    Effect.map((r) => (r.code === 0 ? parseAntigravityModels(r.stdout) : NO_MODELS)),
    Effect.timeout("10 seconds"),
    Effect.orElseSucceed(() => NO_MODELS),
  );
});

export const hasGeminiApiKey = Effect.map(envVar("GEMINI_API_KEY"), (key) =>
  Option.exists(key, (value) => value.trim() !== ""),
);

export const selectAntigravityAuth =
  (hasKey: boolean, signedIn = false) =>
  (methods: ReadonlyArray<AcpAuthMethod>): string | undefined => {
    if (!hasKey && !signedIn) return undefined;
    const preferred = hasKey ? "gemini-api-key" : "oauth-personal";

    return methods.find(({ id }) => id === preferred)?.id;
  };

export const antigravitySupportsStatus = (release: Option.Option<AgentRelease>) =>
  Option.isSome(release) && Option.isNone(outdatedAgent("antigravity", release));

const loginStatus = (bin: string) =>
  runCli(bin, ["login", "--status"]).pipe(
    Effect.map(({ code }) => (code === 0 || code === 1 ? code === 0 : undefined)),
    Effect.timeout("10 seconds"),
    Effect.orElseSucceed(() => undefined),
  );

export const antigravitySignInWorks = Effect.fn("antigravity.signInWorks")(function* (bin: string) {
  if (yield* hasGeminiApiKey) return true;

  return yield* loginStatus(bin);
});

export const antigravityRunAuth = Effect.fn("antigravity.runAuth")(function* (bin: string) {
  const antigravityHasApiKey = yield* hasGeminiApiKey;

  const antigravitySignedIn =
    !antigravityHasApiKey &&
    antigravitySupportsStatus(yield* detectAgentRelease(bin)) &&
    (yield* loginStatus(bin)) === true;

  return { antigravityHasApiKey, antigravitySignedIn };
});

export function antigravityPermissionMode(
  mode: PermissionMode | undefined,
): ReadonlyArray<string> | undefined {
  if (mode === "edit") return ["accept-edits"];

  if (mode === "auto" || mode === "full") return ["auto", "accept-edits"];

  return undefined;
}

export function antigravityInvocation(run: InvocationOptions): AgentInvocation {
  const launch = run.antigravityLaunch;
  const hasKey = run.antigravityHasApiKey === true;
  const signedIn = run.antigravitySignedIn === true;

  const parse = acpReader({
    agentTitle: "Antigravity",
    signInCommand: SIGN_IN_COMMAND.antigravity,
    newSessionId: run.newSessionId,
    sessionId: run.sessionId,
    prompt: run.prompt,
    model: run.model,
    effort: run.effort,
    mode: antigravityPermissionMode(run.antigravityMode),
    preparedImages: run.preparedImages,
    mcpServers: acpMcpServers(launch === undefined ? undefined : withoutFeedback(launch)),
    authMethod: selectAntigravityAuth(hasKey, signedIn),
    requiredAuthError: hasKey
      ? "Antigravity could not use the configured API key. Check GEMINI_API_KEY and update agy before trying again."
      : undefined,
    isSessionAuthError: (error) =>
      !hasKey &&
      !signedIn &&
      error["code"] === -32603 &&
      error["message"] === "Failed to start Antigravity conversation",
    disallowAlways: (call) =>
      call.name === undefined ||
      call.name.startsWith("cutfac_") ||
      /send_feedback_to_cutfac|send feedback/i.test(`${call.name} ${call.title ?? ""}`),
    mcpDispatcher: "call_mcp_tool",
  });

  const invocation: AgentInvocation = {
    command: run.bin,
    args: ["acp"],
    attended: true,
    stdin: acpInitializeLine(1),
    parse,
  };

  return run.env === undefined ? invocation : { ...invocation, env: run.env };
}
