import { randomBytes } from "node:crypto";
import { chmodSync, linkSync, unlinkSync } from "node:fs";
import { createServer, type Socket } from "node:net";

import { Effect, Exit, FiberSet, Option, Scope, Semaphore } from "effect";

import { normalizeControlClient, type NormalizedClient } from "../src/core/externalAccess.ts";
import {
  type ControlError,
  type ControlPresence,
  type ControlRequest,
  type ControlShow,
  type ControlState,
  type ControlWorkspace,
  readRequest,
  writeResponse,
} from "../src/desktopControlProtocol.ts";
import {
  address,
  channel,
  type Channel,
  deadline,
  dial,
  inspect,
  problem,
  socketId,
} from "../src/desktopControlSocket.ts";

export interface Host {
  readonly state: Effect.Effect<ControlState, ControlError>;
  readonly show: (input: ControlShow) => Effect.Effect<void, ControlError>;
  readonly presence: (records: readonly ControlPresence[]) => Effect.Effect<void>;
  readonly listWorkspaces?: Effect.Effect<readonly ControlWorkspace[], ControlError>;
  readonly switchWorkspace?: (root: string) => Effect.Effect<ControlState, ControlError>;
  readonly authorize?: (
    request: ControlRequest,
    client: NormalizedClient,
  ) => Effect.Effect<void, ControlError>;
}

export interface ControlListener {
  readonly clearPresence: Effect.Effect<void>;
  readonly disconnectClient: (clientKey: string) => Effect.Effect<void>;
  readonly disconnectAll: Effect.Effect<void>;
}

const remove = Effect.fn("control.remove")(function* (
  dir: string,
  directoryId: string,
  id: string,
) {
  const current = yield* address(dir, false);

  if (current.directoryId !== directoryId || !Option.contains(yield* socketId(current.socket), id))
    return yield* problem("Cutfac control socket changed.");

  yield* Effect.try({
    try: () => unlinkSync(current.socket),
    catch: () => problem("Could not remove Cutfac control socket."),
  });
});

const reply = (connection: Channel, response: Parameters<typeof writeResponse>[0]) =>
  writeResponse(response).pipe(
    Effect.mapError(() => problem("Invalid Cutfac state.")),
    Effect.flatMap(connection.send),
  );

const handler = (host: Host, clients: ReadonlySet<Socket>) => {
  const active = new Map<Socket, ControlPresence>();
  const socketClients = new Map<Socket, string>();
  const lock = Semaphore.makeUnsafe(1);
  const switchLock = Semaphore.makeUnsafe(1);
  const publish = () => host.presence([...active.values()]);

  const disconnect = (matches: (socket: Socket) => boolean) =>
    lock.withPermit(
      Effect.suspend(() => {
        const before = active.size;

        for (const socket of clients) {
          if (!matches(socket)) continue;
          active.delete(socket);
          socket.destroy();
        }

        return before === active.size ? Effect.void : publish().pipe(deadline, Effect.ignore);
      }),
    );

  const dispatch = Effect.fn("control.dispatch")(function* (
    socket: Socket,
    request: ControlRequest,
  ) {
    if (socket.destroyed) return yield* problem("Cutfac Desktop disconnected.");

    if (active.has(socket) && request.op !== "presence")
      return yield* problem("Expected a presence update.");

    if (request.op === "switch_workspace") return { switchTo: request.root };

    if (request.op === "list_workspaces") {
      if (host.listWorkspaces === undefined)
        return yield* problem("Workspace listing is not available.");

      return { workspaces: yield* host.listWorkspaces };
    }

    const state = yield* host.state;

    if (request.op === "state") return { state };

    if (request.root !== state.workspace.root)
      return yield* problem(
        `Bound to ${request.root}, but Cutfac is showing ${state.workspace.root}. Switch back or reconnect in a new session.`,
      );

    if (request.op === "show") {
      const { op: _op, v: _v, agent: _agent, client: _client, ...input } = request;
      yield* host.show(input);
    } else {
      const { op: _op, v: _v, ...input } = request;
      active.set(socket, input);
      yield* publish();
    }

    return { state };
  });

  const switchWorkspace = Effect.fn("control.switchWorkspace")(function* (root: string) {
    if (host.switchWorkspace === undefined)
      return yield* problem("Workspace switching is not available.");

    const state = yield* switchLock.withPermit(host.switchWorkspace(root)).pipe(
      Effect.timeoutOrElse({
        duration: "20 seconds",
        orElse: () => Effect.fail(problem("Timed out waiting for Cutfac to switch workspaces.")),
      }),
    );

    return { state };
  });

  const handle = Effect.fn("control.handle")(function* (socket: Socket) {
    const connection = yield* channel(socket);

    const frame = Effect.gen(function* () {
      const line = yield* connection.next.pipe(
        Effect.timeout(active.has(socket) ? "60 seconds" : "3 seconds"),
      );

      const request = yield* readRequest(line).pipe(
        Effect.mapError(() => problem("Invalid v1 control request.")),
      );

      const client = normalizeControlClient({
        agent: request.agent,
        client: request.op === "presence" ? request.clientInfo : request.client,
      });

      if (active.has(socket) && socketClients.get(socket) !== client.key)
        return yield* problem("Cannot change clients on an active presence connection.");

      socketClients.set(socket, client.key);

      if (host.authorize) yield* host.authorize(request, client);

      const result = yield* lock.withPermit(dispatch(socket, request)).pipe(deadline);
      // Switching clears presence, which takes the dispatch lock again.
      const response = "switchTo" in result ? yield* switchWorkspace(result.switchTo) : result;
      yield* reply(connection, { v: 1, ok: true, ...response }).pipe(deadline);

      return request.op === "presence";
    });

    yield* Effect.gen(function* () {
      while (yield* frame) continue;
    }).pipe(
      Effect.catchTag("ControlError", ({ message }) =>
        reply(connection, { v: 1, ok: false, message }).pipe(deadline),
      ),
      Effect.raceFirst(connection.closed),
      Effect.ensuring(
        lock.withPermit(
          Effect.suspend(() => {
            socketClients.delete(socket);

            return active.delete(socket) ? publish().pipe(deadline, Effect.ignore) : Effect.void;
          }),
        ),
      ),
    );
  });

  const listener: ControlListener = {
    clearPresence: disconnect((socket) => active.has(socket)),
    disconnectClient: (key) => disconnect((socket) => socketClients.get(socket) === key),
    disconnectAll: disconnect(() => true),
  };

  return { handle, listener };
};

const install = Effect.fn("control.install")(function* (dir: string, host: Host) {
  const { folder, socket, directoryId } = yield* address(dir, true);
  const existing = yield* socketId(socket);

  if (Option.isSome(existing)) {
    const live = yield* dial(socket).pipe(Effect.scoped);

    if (Option.isSome(live)) return yield* problem("Cutfac control socket is already in use.");
    yield* remove(dir, directoryId, existing.value);
  }

  const run = yield* FiberSet.makeRuntime<never>();
  const clients = new Set<Socket>();
  const { handle, listener } = handler(host, clients);

  const server = createServer((client) => {
    if (clients.size >= 32) {
      client.destroy();

      return;
    }

    clients.add(client);
    run(
      handle(client).pipe(
        Effect.ignoreCause,
        Effect.ensuring(
          Effect.sync(() => {
            clients.delete(client);
            client.destroy();
          }),
        ),
      ),
    );
  });

  // Node unlinks its bind path unconditionally on close. Publish a hard link
  // instead, so shutdown cannot unlink a replacement at the public address.
  const bind = `${folder}/${randomBytes(6).toString("base64url")}`;

  if (Option.isSome(yield* inspect(bind)))
    return yield* problem("Control socket bind path in use.");
  yield* Effect.addFinalizer(() =>
    Effect.andThen(
      Effect.sync(() => server.close()),
      listener.disconnectAll,
    ),
  );

  yield* Effect.callback<void, ControlError>((resume) => {
    server.on("error", () =>
      resume(Effect.fail(problem("Could not listen for Cutfac control requests."))),
    );
    server.listen(bind, () => resume(Effect.void));
  }).pipe(deadline);

  const failed = () => problem(`Could not publish Cutfac control socket at ${socket}.`);
  yield* Effect.try({ try: () => chmodSync(bind, 0o600), catch: failed });
  const id = yield* socketId(bind);

  if (Option.isNone(id)) return yield* failed();

  yield* Effect.acquireRelease(
    Effect.try({
      try: () => {
        linkSync(bind, socket);
        unlinkSync(bind);
      },
      catch: failed,
    }),
    () => remove(dir, directoryId, id.value).pipe(Effect.ignore),
  );

  if (!Option.contains(yield* socketId(socket), id.value)) return yield* failed();

  return listener;
});

export const listenControl = Effect.fn("listenControl")(function* (
  dir: string,
  host: Host,
): Effect.fn.Return<ControlListener, ControlError, Scope.Scope> {
  const scope = yield* Scope.fork(yield* Effect.scope);

  return yield* install(dir, host).pipe(
    Scope.provide(scope),
    Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
  );
});
