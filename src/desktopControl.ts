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

const approvalDeadline = Effect.timeoutOrElse({
  duration: "50 seconds",
  orElse: () => Effect.fail(problem("Cutfac Desktop did not respond in time.")),
});

const exchange = Effect.fn("control.exchange")(function* (
  socket: Channel,
  request: ControlRequest,
) {
  const line = yield* writeRequest(request).pipe(
    Effect.mapError(() => problem("Invalid Cutfac control request.")),
  );

  yield* socket.send(line);

  const reply = yield* readResponse(yield* socket.next).pipe(
    Effect.mapError(() => problem("Invalid Cutfac control response.")),
  );

  if (!reply.ok) return yield* problem(reply.message);

  return reply.state;
}, approvalDeadline);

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
            Effect.mapError((error) => (error === absent ? manual() : error)),
          );
        }),
    ),
  );
});

export const showControl = (input: ControlShow, meta?: ControlClientMeta) =>
  once({ ...input, v: 1, op: "show", ...clientFields(meta) }).pipe(
    Effect.mapError((error) => (error === absent ? manual() : error)),
  );

export const makePresence = Effect.gen(function* () {
  const updates = yield* Queue.sliding<ControlPresence>(1);
  const latest = yield* Ref.make<Option.Option<ControlPresence>>(Option.none());

  const session = Effect.gen(function* () {
    const socket = yield* connect();

    while (true) {
      const current = yield* Ref.get(latest);

      if (Option.isNone(current)) return;
      yield* exchange(socket, { ...current.value, v: 1, op: "presence" });

      const update = yield* Queue.take(updates).pipe(
        Effect.timeoutOrElse({
          duration: "20 seconds",
          orElse: () => Effect.succeed(current.value),
        }),
        Effect.raceFirst(Effect.andThen(socket.closed, Effect.fail(absent))),
      );

      yield* Ref.set(latest, Option.some(update));
    }
  }).pipe(Effect.scoped);

  yield* Effect.gen(function* () {
    yield* Ref.set(latest, Option.some(yield* Queue.take(updates)));

    while (true) {
      const result = yield* Effect.result(session);

      if (
        Result.isFailure(result) &&
        result.failure.message.startsWith(`${APPROVAL_REQUIRED_CODE}:`)
      )
        return yield* Queue.shutdown(updates);

      const next = yield* Queue.take(updates).pipe(Effect.timeoutOption("2 seconds"));

      if (Option.isSome(next)) yield* Ref.set(latest, next);
    }
  }).pipe(Effect.forkScoped);

  return (input: ControlPresence) => Queue.offer(updates, input).pipe(Effect.asVoid);
});
