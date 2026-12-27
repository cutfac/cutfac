import { Context, Effect, Option, Queue, Ref, Result, Schedule, type Types } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { AppData } from "./core/appData.ts";
import { COMPILED } from "./core/build.ts";
import { APPROVAL_REQUIRED_CODE } from "./core/externalAccess.ts";
import {
  BACKGROUND_LAUNCH_FLAG,
  type ControlClientMeta,
  ControlError,
  type ControlPresence,
  type ControlRequest,
  type ControlShow,
  type ControlState,
  type ControlWorkspace,
  readResponse,
  writeRequest,
} from "./desktopControlProtocol.ts";
import {
  absent,
  address,
  type Channel,
  deadline,
  dial,
  problem,
  socketId,
} from "./desktopControlSocket.ts";

const connect = Effect.fn("control.connect")(function* () {
  const dir = yield* AppData;

  if (Option.isNone(dir)) return yield* problem("Cutfac app data is unavailable.");
  const endpoint = yield* address(dir.value, false);
  const id = yield* socketId(endpoint.socket);

  if (Option.isNone(id)) return yield* absent;
  const result = yield* dial(endpoint.socket);

  if (Option.isNone(result)) return yield* absent;

  const current = yield* address(dir.value, false);

  if (
    current.directoryId !== endpoint.directoryId ||
    !Option.contains(yield* socketId(current.socket), id.value)
  )
    return yield* problem("Cutfac control socket changed while connecting.");

  return result.value;
});

const invalidResponse = () => problem("Invalid Cutfac control response.");

const exchangeRaw = Effect.fn("control.exchangeRaw")(
  function* (socket: Channel, request: ControlRequest) {
    const line = yield* writeRequest(request).pipe(
      Effect.mapError(() => problem("Invalid Cutfac control request.")),
    );

    yield* socket.send(line);

    const reply = yield* readResponse(yield* socket.next).pipe(Effect.mapError(invalidResponse));

    if (!reply.ok) return yield* problem(reply.message);

    return reply;
  },
  (effect, _socket, request) =>
    Effect.timeoutOrElse(effect, {
      duration: request.op === "switch_workspace" ? "70 seconds" : "50 seconds",
      orElse: () => Effect.fail(problem("Cutfac Desktop did not respond in time.")),
    }),
);

const exchange = Effect.fn("control.exchange")(function* (
  socket: Channel,
  request: ControlRequest,
): Effect.fn.Return<ControlState, ControlError> {
  const reply = yield* exchangeRaw(socket, request);

  if (!("state" in reply) || reply.state === undefined) return yield* invalidResponse();

  return reply.state;
});

const once = Effect.fn("control.once")(function* (request: ControlRequest) {
  return yield* exchange(yield* connect(), request);
}, Effect.scoped);

const startFailed = () => problem("Could not start Cutfac Desktop. Open it manually and retry.");

export const launchPackagedDesktop = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const code = yield* spawner
    .exitCode(
      ChildProcess.make(
        "/usr/bin/open",
        ["-g", "-b", "com.cutfac.app", "--args", BACKGROUND_LAUNCH_FLAG],
        {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          forceKillAfter: "500 millis",
        },
      ),
    )
    .pipe(Effect.mapError(startFailed), deadline);

  if (code !== 0) return yield* startFailed();
}).pipe(Effect.asVoid);

const manual = () =>
  new ControlError({
    message: COMPILED
      ? "Open Cutfac Desktop and retry."
      : "Start Cutfac Dev with bun run desktop:dev and retry.",
    unavailable: true,
  });

const manualIfAbsent = Effect.mapError((error: ControlError) =>
  error === absent ? manual() : error,
);

export const DesktopLaunch = Context.Reference<typeof launchPackagedDesktop>(
  "cutfac/DesktopLaunch",
  {
    defaultValue: () =>
      COMPILED && process.platform === "darwin" ? launchPackagedDesktop : Effect.fail(manual()),
  },
);

const clientFields = (meta?: ControlClientMeta) => {
  const fields: Types.Mutable<ControlClientMeta> = {};

  if (meta?.agent !== undefined) fields.agent = meta.agent;

  if (meta?.client !== undefined) fields.client = meta.client;

  return fields;
};

export const readControl = Effect.fn("readControl")(function* (
  launch: boolean,
  meta?: ControlClientMeta,
) {
  const read = once({ v: 1, op: "state", ...clientFields(meta) });

  return yield* read.pipe(
    Effect.catchIf(
      (error) => error === absent,
      () =>
        Effect.gen(function* () {
          if (!launch) return yield* manual();
          yield* yield* DesktopLaunch;

          return yield* read.pipe(
            Effect.retry({
              times: 32,
              while: (error) =>
                error === absent ||
                error.message ===
                  "No active Cutfac workspace is ready. Open a workspace and try again.",
              schedule: Schedule.spaced("250 millis").pipe(
                Schedule.while(({ elapsed }) => elapsed < 9_000),
              ),
            }),
            manualIfAbsent,
          );
        }),
    ),
  );
});

export const showControl = (input: ControlShow, meta?: ControlClientMeta) =>
  once({ ...input, v: 1, op: "show", ...clientFields(meta) }).pipe(manualIfAbsent);

export const listWorkspacesControl = Effect.fn("listWorkspacesControl")(function* (
  meta?: ControlClientMeta,
): Effect.fn.Return<readonly ControlWorkspace[], ControlError> {
  const reply = yield* connect().pipe(
    Effect.flatMap((socket) =>
      exchangeRaw(socket, { v: 1, op: "list_workspaces", ...clientFields(meta) }),
    ),
    Effect.scoped,
    manualIfAbsent,
  );

  if (!("workspaces" in reply)) return yield* invalidResponse();

  return reply.workspaces;
});

export const switchWorkspaceControl = Effect.fn("switchWorkspaceControl")(function* (
  root: string,
  meta?: ControlClientMeta,
): Effect.fn.Return<ControlState, ControlError> {
  return yield* once({ v: 1, op: "switch_workspace", root, ...clientFields(meta) });
}, manualIfAbsent);

export const makePresence = Effect.gen(function* () {
  const updates = yield* Queue.sliding<void>(1);
  const latest = yield* Ref.make<Option.Option<ControlPresence>>(Option.none());
  const attempted = yield* Ref.make<Option.Option<ControlPresence>>(Option.none());

  const snapshot = Effect.andThen(Queue.poll(updates), Ref.get(latest));

  const changed = Effect.gen(function* () {
    const before = yield* Ref.get(attempted);
    const after = yield* Ref.get(latest);

    return Option.isSome(after) && Option.getOrUndefined(before) !== after.value;
  });

  const session = Effect.gen(function* () {
    const initial = yield* snapshot;

    if (Option.isNone(initial)) return;
    yield* Ref.set(attempted, initial);
    const connection = yield* connect();
    const disconnected = Effect.andThen(connection.closed, Effect.fail(absent));

    // Bun can close a socket without completing its pending write callback.
    const socket = {
      ...connection,
      send: (line: string) => connection.send(line).pipe(Effect.raceFirst(disconnected)),
    };

    while (true) {
      const current = yield* snapshot;

      if (Option.isNone(current) || current.value.root !== initial.value.root) return;
      yield* Ref.set(attempted, current);
      yield* exchange(socket, { ...current.value, v: 1, op: "presence" });

      if (yield* changed) continue;
      yield* Queue.take(updates).pipe(
        Effect.timeoutOption("20 seconds"),
        Effect.raceFirst(disconnected),
      );
    }
  }).pipe(Effect.scoped);

  yield* Effect.gen(function* () {
    if (Option.isNone(yield* Ref.get(latest))) yield* Queue.take(updates);

    while (true) {
      const result = yield* Effect.result(session);

      if (
        Result.isFailure(result) &&
        result.failure.message.startsWith(`${APPROVAL_REQUIRED_CODE}:`)
      )
        return yield* Queue.shutdown(updates);

      if (yield* changed) continue;
      yield* Queue.take(updates).pipe(Effect.timeoutOption("2 seconds"));
    }
  }).pipe(Effect.forkScoped);

  return (input: ControlPresence) =>
    Ref.set(latest, Option.some(input)).pipe(
      Effect.andThen(Queue.offer(updates, undefined)),
      Effect.asVoid,
    );
});
