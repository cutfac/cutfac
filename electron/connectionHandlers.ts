import { Effect, Latch, Ref, Schema } from "effect";

import { ConnectionChoice, ConnectionReport } from "../src/core/agentConnections.ts";
import { inspectClaudeAllowPreset, setClaudeAllowPreset } from "../src/core/claudeAllowPreset.ts";
import { ApprovalDecision, clientKeySchema } from "../src/core/externalAccess.ts";
import { AGENTS, type AgentName } from "../src/core/schema.ts";
import { fromBoard } from "./appIpc.ts";
import { ControlAccess } from "./controlAccess.ts";
import {
  CHOOSE_CONNECTIONS_CHANNEL,
  CLAUDE_ALLOW_PRESET_CHANNEL,
  CONNECTIONS_CHANNEL,
  DISMISS_NOTICE_CHANNEL,
  EXTERNAL_ACCESS_CHANNEL,
  REQUEST_APPROVALS_CHANNEL,
  RESPOND_APPROVAL_CHANNEL,
  REVOKE_EXTERNAL_CLIENT_CHANNEL,
  SET_CLAUDE_ALLOW_PRESET_CHANNEL,
  SET_CONNECTION_CHANNEL,
  SET_EXTERNAL_ACCESS_CHANNEL,
} from "./ipc.ts";
import { answer, listen } from "./ipcHandlers.ts";
import { Install, runCli, SidecarFailed } from "./sidecar.ts";

const notice = Ref.makeUnsafe<ConnectionReport["notice"]>([]);

const refreshed = Latch.makeUnsafe(true);

const choices = Schema.Array(ConnectionChoice).check(Schema.isMaxLength(AGENTS.length));

const noInput = { schema: Schema.Undefined, what: "input" };

const connect = Effect.fn("connections.connect")(function* (...args: string[]) {
  const { stdout } = yield* runCli(["connect", "--json", ...args], { quiet: true });

  return yield* Schema.decodeEffect(Schema.fromJsonString(ConnectionReport))(stdout).pipe(
    Effect.mapError(
      () => new SidecarFailed({ message: "Could not read agent connection status." }),
    ),
  );
});

export const refreshConnections = refreshed.close.pipe(
  Effect.andThen(connect("--auto")),
  Effect.flatMap((report) => Ref.set(notice, report.dismissed ? [] : report.notice)),
  Effect.catch(() => Effect.logWarning("Could not refresh agent connections.")),
  Effect.ensuring(refreshed.open),
);

const withNotice = Effect.fn("connections.withNotice")(function* (report: ConnectionReport) {
  const pending = yield* Ref.updateAndGet(notice, (names) =>
    report.dismissed
      ? []
      : names.filter(
          (name) =>
            !report.results.some(
              (result) =>
                result.agent === name &&
                (result.off || (!result.connected && result.error === undefined)),
            ),
        ),
  );

  return {
    ...report,
    notice: pending.filter((name) =>
      report.results.some(
        ({ agent, detected, connected, off, error }) =>
          agent === name && detected && connected && !off && error === undefined,
      ),
    ),
  };
});

const request = (...args: string[]) =>
  refreshed.await.pipe(Effect.andThen(connect(...args)), Effect.flatMap(withNotice));

const syncAccess = Effect.fn("connections.syncAccess")(function* (
  selection: readonly ConnectionChoice[],
  report: ConnectionReport,
) {
  const access = yield* ControlAccess;
  const connected: AgentName[] = [];
  const turnedOff: AgentName[] = [];

  for (const { agent, enabled } of selection) {
    if (!enabled) {
      turnedOff.push(agent);
      continue;
    }

    const result = report.results.find((item) => item.agent === agent);

    if (result?.connected && !result.off && result.error === undefined) connected.push(agent);
  }

  if (connected.length > 0) yield* access.ensureEnabledForConnect(connected);

  if (turnedOff.length > 0) yield* access.syncRevokedAgents(turnedOff);
});

const dismiss = Effect.gen(function* () {
  yield* refreshed.await;
  const report = yield* connect("--dismiss");

  if (!report.dismissed) {
    return yield* new SidecarFailed({ message: "Could not save the notice dismissal. Try again." });
  }

  yield* Ref.set(notice, []);
});

export function handleConnections() {
  answer(CONNECTIONS_CHANNEL, fromBoard, noInput, () => request("--status"));
  answer(
    SET_CONNECTION_CHANNEL,
    fromBoard,
    { schema: ConnectionChoice, what: "connection" },
    (choice) =>
      request("--agent", choice.agent, ...(choice.enabled ? [] : ["--off"])).pipe(
        Effect.tap((report) => syncAccess([choice], report)),
      ),
  );
  answer(
    CHOOSE_CONNECTIONS_CHANNEL,
    fromBoard,
    { schema: choices, what: "connections" },
    (selection) =>
      Schema.encodeEffect(Schema.fromJsonString(choices))(selection).pipe(
        Effect.flatMap((json) => request("--selection", json)),
        Effect.tap((report) => syncAccess(selection, report)),
      ),
  );
  answer(DISMISS_NOTICE_CHANNEL, fromBoard, noInput, () => dismiss);
}

export function handleExternalAccess() {
  answer(CLAUDE_ALLOW_PRESET_CHANNEL, fromBoard, noInput, () =>
    Effect.flatMap(Install, ({ packaged }) => inspectClaudeAllowPreset({ packaged })),
  );
  answer(
    SET_CLAUDE_ALLOW_PRESET_CHANNEL,
    fromBoard,
    { schema: Schema.Boolean, what: "Claude auto-allow preset" },
    (enabled) =>
      Effect.flatMap(Install, ({ packaged }) => setClaudeAllowPreset(enabled, { packaged })),
  );
  answer(EXTERNAL_ACCESS_CHANNEL, fromBoard, noInput, () =>
    ControlAccess.use((access) => access.snapshot),
  );
  answer(
    SET_EXTERNAL_ACCESS_CHANNEL,
    fromBoard,
    { schema: Schema.Boolean, what: "external access setting" },
    (enabled) => ControlAccess.use((access) => access.setEnabled(enabled)),
  );
  answer(
    REVOKE_EXTERNAL_CLIENT_CHANNEL,
    fromBoard,
    { schema: clientKeySchema, what: "external client key" },
    (key) => ControlAccess.use((access) => access.revokeClient(key)),
  );
  answer(
    RESPOND_APPROVAL_CHANNEL,
    fromBoard,
    { schema: ApprovalDecision, what: "approval decision" },
    (decision) => ControlAccess.use((access) => access.respondApproval(decision)),
  );
  listen(REQUEST_APPROVALS_CHANNEL, fromBoard, noInput, () =>
    ControlAccess.use((access) => access.replayApprovals),
  );
}
