import { Effect, Option, Schema } from "effect";

import {
  type ConnectionChoice,
  type ConnectionReport,
  type ConnectionResult,
  OnboardingOutcome,
} from "./agentConnections.ts";
import type { CliEntry } from "./agents.ts";
import { COMPILED } from "./build.ts";
import { WorkspaceError } from "./errors.ts";
import { preapproveExternalAgents } from "./externalAccess.ts";
import { editGlobalEntry } from "./globalEntry.ts";
import { globalFile, serializeCodex, serializeConnections } from "./globalFiles.ts";
import { which } from "./process.ts";
import { AGENTS, AgentName, agentBinary } from "./schema.ts";

export type ConnectionRequest =
  | { readonly mode: "status" | "auto" | "dismiss" }
  | { readonly mode: "on" | "off"; readonly target: AgentName | "all" | "detected" }
  | { readonly mode: "selection"; readonly choices: readonly ConnectionChoice[] };

type Action = "status" | "on" | "off" | "auto";

export const isSkippedUndetected = (request: ConnectionRequest, detected: boolean) =>
  !detected &&
  (request.mode === "auto" ||
    request.mode === "on" ||
    (request.mode === "off" && request.target === "detected"));

const Preferences = Schema.fromJsonString(
  Schema.Struct({
    off: Schema.Array(AgentName),
    dismissed: Schema.Boolean,
    onboarding: Schema.optionalKey(OnboardingOutcome),
  }),
);

const preferences = Effect.fn("globalAgents.preferences")(function* () {
  const { file, text, save } = yield* globalFile("preferences");
  const invalid = () => new WorkspaceError({ message: `Check agent preferences in ${file}.` });

  const value: typeof Preferences.Type = Option.isNone(text)
    ? { off: [], dismissed: false }
    : yield* Schema.decodeEffect(Preferences)(text.value, { onExcessProperty: "error" }).pipe(
        Effect.mapError(invalid),
      );

  const update = Effect.fnUntraced(function* (changes: Partial<typeof Preferences.Type>) {
    const encoded = yield* Schema.encodeEffect(Preferences)({ ...value, ...changes }).pipe(
      Effect.mapError(invalid),
    );

    yield* save(`${encoded}\n`);
  });

  return { ...value, update };
});

function actionFor(
  request: ConnectionRequest,
  agent: AgentName,
  detected: boolean,
  off: boolean,
): Action {
  switch (request.mode) {
    case "status":
    case "dismiss":
      return "status";
    case "auto":
      return detected && !off ? "auto" : "status";
    case "selection": {
      const choice = request.choices.find((item) => item.agent === agent);

      if (choice === undefined) return "status";

      return choice.enabled ? "on" : "off";
    }

    case "on":
      return detected &&
        (request.target === "detected" || request.target === "all" || request.target === agent)
        ? "on"
        : "status";
    case "off":
      if (request.target === "detected") return detected ? "off" : "status";

      return request.target === "all" || request.target === agent ? "off" : "status";
  }
}

const server = COMPILED ? "cutfac" : "cutfac-dev";

const quote = (arg: string) => (/^[\w./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`);

const edit = Effect.fn("globalAgents.edit")(function* (
  cli: CliEntry,
  agent: AgentName,
  action: Action,
) {
  const config = yield* globalFile(agent);
  const text = Option.getOrElse(config.text, () => (agent === "codex" ? "" : "{}"));
  const launch = { command: cli.command, args: [...cli.args, "mcp", "--agent", agent] };

  const invalid = () =>
    new WorkspaceError({
      message: `Check ${config.file} for invalid configuration or a conflicting “${server}” entry. Fix it and retry.`,
    });

  const planned = yield* editGlobalEntry({ agent, name: server, launch, action, text }).pipe(
    Effect.mapError(invalid),
  );

  if (action === "status" || (action === "auto" && planned.text === text)) return planned.connected;

  if (planned.connected !== (action !== "off")) return yield* invalid();

  if (planned.text !== text) {
    yield* config.save(planned.text);
    const saved = yield* globalFile(agent);

    if (saved.file !== config.file || !Option.contains(saved.text, planned.text))
      return yield* invalid();
  }

  return planned.connected;
});

const failedResult = Effect.fn("globalAgents.failedResult")(function* (
  cli: CliEntry,
  agent: AgentName,
  detected: boolean,
  error: WorkspaceError,
  knownOff: boolean,
) {
  const connected = yield* edit(cli, agent, "status").pipe(Effect.orElseSucceed(() => false));

  const off = yield* preferences().pipe(
    Effect.map((prefs) => prefs.off.includes(agent)),
    Effect.orElseSucceed(() => knownOff),
  );

  return { agent, detected, connected, off, error: error.message };
});

const apply = Effect.fn("globalAgents.apply")(function* (
  cli: CliEntry,
  request: ConnectionRequest,
  agent: AgentName,
  detected: boolean,
): Effect.fn.Return<ConnectionResult, WorkspaceError, Effect.Services<ReturnType<typeof edit>>> {
  const prefs = yield* preferences();
  const off = prefs.off.includes(agent);

  if (isSkippedUndetected(request, detected)) return { agent, detected, connected: false, off };

  const action = actionFor(request, agent, detected, off);

  if (action === "on" && !detected) {
    return yield* new WorkspaceError({
      message: `Install ${agentBinary(agent)} and check your PATH.`,
    });
  }

  if (action === "off" && !off) {
    yield* prefs.update({ off: [...prefs.off, agent] });
  }

  const change = edit(cli, agent, action);

  const write =
    agent === "codex" && action !== "status" ? serializeCodex(action !== "off", change) : change;

  return yield* write.pipe(
    Effect.tap((connected) => {
      if (action !== "on" || !connected || !off) return Effect.void;

      return prefs.update({
        off: prefs.off.filter((name) => name !== agent),
      });
    }),
    Effect.map((connected) => ({
      agent,
      detected,
      connected,
      off: action === "off" || (off && action !== "on"),
    })),
    Effect.catch((error) => failedResult(cli, agent, detected, error, off || action === "off")),
  );
});

export const globalAgents = Effect.fn("globalAgents")(function* (
  cli: CliEntry,
  request: ConnectionRequest,
) {
  const command = [cli.command, ...cli.args, "connect"].map(quote).join(" ");

  function report(
    prefs: Pick<ConnectionReport, "dismissed" | "onboarding">,
    results: readonly ConnectionResult[],
    notice: readonly AgentName[],
  ): ConnectionReport {
    const { dismissed, onboarding } = prefs;
    const base = { server, command, results, notice, dismissed };

    return onboarding === undefined ? base : { ...base, onboarding };
  }

  const agents = yield* Effect.forEach(AGENTS, (agent) =>
    Effect.gen(function* () {
      const detected = Option.isSome(yield* which(agentBinary(agent)));

      return { agent, detected };
    }),
  );

  const run = Effect.gen(function* () {
    const prefs = yield* preferences();

    if (request.mode === "dismiss" && !prefs.dismissed) {
      yield* prefs.update({ dismissed: true });
    }

    const results = yield* Effect.forEach(agents, ({ agent, detected }) =>
      apply(cli, request, agent, detected).pipe(
        Effect.catch((error) =>
          failedResult(cli, agent, detected, error, prefs.off.includes(agent)),
        ),
      ),
    );

    const connected =
      request.mode === "on" || request.mode === "selection" || request.mode === "auto"
        ? results.filter((r) => r.connected && !r.off && r.error === undefined).map((r) => r.agent)
        : [];

    const turnedOff =
      request.mode === "off" || request.mode === "selection"
        ? results.filter((r) => r.off && !r.connected && r.error === undefined).map((r) => r.agent)
        : [];

    if (connected.length > 0 || turnedOff.length > 0) {
      yield* preapproveExternalAgents(connected, { revokeOffAgents: turnedOff }).pipe(
        Effect.ignore,
      );
    }

    if (request.mode === "selection") {
      const latest = yield* preferences();

      const selected = results.filter(({ agent }) =>
        request.choices.some((choice) => choice.agent === agent),
      );

      yield* latest.update({
        dismissed: true,
        onboarding: { choices: [...request.choices], results: selected },
      });
    }

    const latestPrefs =
      request.mode === "selection" || request.mode === "dismiss" ? yield* preferences() : prefs;

    const notice =
      request.mode === "auto" && !latestPrefs.dismissed
        ? results.flatMap((result) =>
            result.detected && result.connected && !result.off && result.error === undefined
              ? [result.agent]
              : [],
          )
        : [];

    return report(latestPrefs, results, notice);
  });

  return yield* (request.mode === "status" ? run : serializeConnections(run)).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const prefs = yield* Effect.option(preferences());

        const results = yield* Effect.forEach(agents, ({ agent, detected }) =>
          failedResult(
            cli,
            agent,
            detected,
            error,
            Option.exists(prefs, (value) => value.off.includes(agent)),
          ),
        );

        return report(
          Option.getOrElse(prefs, () => ({ dismissed: false })),
          results,
          [],
        );
      }),
    ),
  );
});
