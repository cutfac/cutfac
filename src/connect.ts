// @effect-diagnostics strictEffectProvide:off
import { Console, Effect, Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";

import type { ConnectionReport } from "./core/agentConnections.ts";
import type { CliEntry } from "./core/agents.ts";
import { CommandFailed, InvalidRequest } from "./core/errors.ts";
import type { ConnectionRequest } from "./core/globalAgents.ts";
import { AGENTS, type AgentName } from "./core/schema.ts";

const flags = {
  agent: Flag.Literals("agent", [...AGENTS, "all"]).pipe(Flag.optional),
  off: Flag.Boolean("off").pipe(
    Flag.withDescription("Remove the connection and stop automatic refresh"),
    Flag.withDefault(false),
  ),
  json: Flag.Boolean("json").pipe(
    Flag.withDescription("Print a JSON connection report"),
    Flag.withDefault(false),
  ),
  status: Flag.Boolean("status").pipe(Flag.withDefault(false), Flag.withHidden),
  auto: Flag.Boolean("auto").pipe(Flag.withDefault(false), Flag.withHidden),
  dismiss: Flag.Boolean("dismiss").pipe(Flag.withDefault(false), Flag.withHidden),
  selection: Flag.String("selection").pipe(Flag.optional, Flag.withHidden),
};

function targeted(request: ConnectionRequest, agent: AgentName) {
  switch (request.mode) {
    case "on":
    case "off":
      return request.target === "all" || request.target === "detected" || request.target === agent;
    case "selection":
      return request.choices.some((choice) => choice.agent === agent);
    default:
      return true;
  }
}

const print = Effect.fn("connect.print")(function* (
  report: ConnectionReport,
  request: ConnectionRequest,
  json: boolean,
  ConnectionReport: typeof import("./core/agentConnections.ts").ConnectionReport,
  isSkippedUndetected: typeof import("./core/globalAgents.ts").isSkippedUndetected,
) {
  const results = report.results.filter(({ agent }) => targeted(request, agent));

  const skipped = (detected: boolean) => isSkippedUndetected(request, detected);

  if (json) {
    yield* Console.log(yield* Schema.encodeEffect(Schema.fromJsonString(ConnectionReport))(report));
  } else {
    for (const { agent, detected, connected, off, error } of results) {
      const status =
        error ??
        (skipped(detected)
          ? "not detected"
          : off
            ? "off"
            : connected
              ? "connected"
              : "not connected");

      yield* Console.log(`${agent}: ${status}`);
    }

    if (results.some((result) => result.error === undefined && !skipped(result.detected))) {
      yield* Console.log(
        `Restart the affected agents and check their MCP server lists for ${report.server}.`,
      );
    }
  }

  if (
    ((request.mode === "selection" || request.mode === "dismiss") && !report.dismissed) ||
    (request.mode === "selection" && report.onboarding === undefined) ||
    results.some((result) => result.error !== undefined)
  ) {
    return yield* new CommandFailed({ message: "Some agent connections need attention." });
  }
});

export const connectCommand = (cli: CliEntry) =>
  Command.make(
    "connect",
    flags,
    Effect.fn("cli.connect")(function* (options) {
      const { agent, off, status, auto, dismiss, json } = options;

      const modes = [
        status,
        auto,
        dismiss,
        Option.isSome(options.selection),
        off || Option.isSome(agent),
      ];

      if (modes.filter(Boolean).length > 1) {
        return yield* new InvalidRequest({ message: "Choose one connection operation." });
      }

      const [
        { ConnectionReport, ConnectionChoice },
        { globalAgents, isSkippedUndetected },
        { appData },
      ] = yield* Effect.promise(() =>
        Promise.all([
          import("./core/agentConnections.ts"),
          import("./core/globalAgents.ts"),
          import("./plan.ts"),
        ]),
      );

      const run = (request: ConnectionRequest) =>
        globalAgents(cli, request).pipe(
          Effect.provide(appData),
          Effect.flatMap((report) =>
            print(report, request, json, ConnectionReport, isSkippedUndetected),
          ),
        );

      if (status) return yield* run({ mode: "status" });

      if (auto) return yield* run({ mode: "auto" });

      if (dismiss) return yield* run({ mode: "dismiss" });

      if (Option.isSome(options.selection)) {
        const selection = Schema.decodeUnknownOption(
          Schema.fromJsonString(Schema.Array(ConnectionChoice)),
          { onExcessProperty: "error" },
        );

        const choices = selection(options.selection.value);

        if (
          Option.isNone(choices) ||
          new Set(choices.value.map((choice) => choice.agent)).size !== choices.value.length
        ) {
          return yield* new InvalidRequest({
            message: "Supply one enabled choice per selected agent.",
          });
        }

        return yield* run({ mode: "selection", choices: choices.value });
      }

      return yield* run({
        mode: off ? "off" : "on",
        target: Option.getOrElse(agent, () => "detected" as const),
      });
    }),
  ).pipe(Command.withDescription("Connect Cutfac to agents for this user, without a workspace"));
