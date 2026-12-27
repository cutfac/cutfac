import { Effect, Latch, Ref, Schema } from "effect";

import { ConnectionChoice, ConnectionReport } from "../src/core/agentConnections.ts";
import { AGENTS } from "../src/core/schema.ts";
import { fromBoard } from "./appIpc.ts";
import {
  CHOOSE_CONNECTIONS_CHANNEL,
  CONNECTIONS_CHANNEL,
  DISMISS_NOTICE_CHANNEL,
  SET_CONNECTION_CHANNEL,
} from "./ipc.ts";
import { answer } from "./ipcHandlers.ts";
import { runCli, SidecarFailed } from "./sidecar.ts";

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
    ({ agent, enabled }) => request("--agent", agent, ...(enabled ? [] : ["--off"])),
  );
  answer(
    CHOOSE_CONNECTIONS_CHANNEL,
    fromBoard,
    { schema: choices, what: "connections" },
    (selection) =>
      Schema.encodeEffect(Schema.fromJsonString(choices))(selection).pipe(
        Effect.flatMap((json) => request("--selection", json)),
      ),
  );
  answer(DISMISS_NOTICE_CHANNEL, fromBoard, noInput, () => dismiss);
}
