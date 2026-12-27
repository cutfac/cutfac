import {
  Context,
  type Crypto,
  Deferred,
  type Duration,
  Effect,
  Exit,
  type FileSystem,
  Layer,
  Option,
  type Path,
  Ref,
  Scope,
  Semaphore,
} from "effect";
import type { BrowserWindow, WebFrameMain } from "electron";

import { AppData } from "../src/core/appData.ts";
import { newUuid } from "../src/core/crypto.ts";
import { WorkspaceError } from "../src/core/errors.ts";
import {
  APPROVAL_REQUIRED_CODE,
  type ApprovalDecision,
  type ApprovalPrompt,
  approveExternalClient,
  isClientApproved,
  type NormalizedClient,
  preapproveExternalAgents,
  readExternalAccess,
  revokeExternalClient,
  setExternalAccessEnabled,
  toExternalAccessSnapshot,
} from "../src/core/externalAccess.ts";
import type { AgentName } from "../src/core/schema.ts";
import { ControlError, type ControlRequest } from "../src/desktopControlProtocol.ts";
import { AppState } from "./appState.ts";
import { type ControlListener, type Host, listenControl } from "./controlSocket.ts";
import { APPROVAL_REQUESTS_CHANNEL } from "./ipc.ts";

export interface ControlOptions {
  readonly approvalTimeout?: Duration.Input;
  readonly notifyAttention?: (window: BrowserWindow) => void;
}

interface AccessHost extends Host {
  readonly board: Effect.Effect<{ window: BrowserWindow; frame: WebFrameMain }, ControlError>;
}

interface Pending {
  readonly client: NormalizedClient;
  readonly prompt: ApprovalPrompt;
  readonly deferred: Deferred.Deferred<boolean, ControlError>;
  waiters: number;
}

export const approvalRequiredError = () =>
  new ControlError({ message: `${APPROVAL_REQUIRED_CODE}: Open Cutfac to allow this agent.` });

const disabled = () =>
  new ControlError({ message: "External access is turned off in Cutfac.", unavailable: true });

const makeApprovals = Effect.fnUntraced(function* (
  board: AccessHost["board"],
  options: ControlOptions,
) {
  const scope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const pending = new Map<string, Pending>();
  const revoked = new Set<string>();

  const publish = (frame: WebFrameMain) =>
    Effect.try({
      try: () =>
        frame.send(
          APPROVAL_REQUESTS_CHANNEL,
          [...pending.values()].map(({ prompt }) => prompt),
        ),
      catch: approvalRequiredError,
    });

  const replayApprovals = board.pipe(
    Effect.flatMap(({ frame }) => publish(frame)),
    Effect.ignore,
  );

  const finish = Effect.fnUntraced(function* (entry: Pending, allow: boolean) {
    if (pending.get(entry.client.key) !== entry) return;
    pending.delete(entry.client.key);
    yield* replayApprovals;

    if (allow) yield* Deferred.succeed(entry.deferred, true);
    else yield* Deferred.fail(entry.deferred, approvalRequiredError());
  });

  const admit = Effect.fn("control.admit")(function* (
    request: ControlRequest,
    client: NormalizedClient,
  ) {
    const state = yield* readExternalAccess.pipe(
      Effect.mapError(({ message }) => new ControlError({ message })),
    );

    if (!state.externalAccessEnabled) return yield* disabled();

    if (isClientApproved(state, client)) return Option.none<Pending>();

    // A revoked socket sees only a disconnect. Its background reconnect must not prompt.
    if (request.op === "presence" && revoked.has(client.key)) return yield* approvalRequiredError();

    const { frame, window } = yield* board.pipe(Effect.mapError(approvalRequiredError));
    const existing = pending.get(client.key);

    if (existing) {
      existing.waiters++;

      return Option.some(existing);
    }

    const entry: Pending = {
      client,
      prompt: {
        id: yield* newUuid,
        clientKey: client.key,
        label: client.label,
        ...(Option.isSome(client.version) && { version: client.version.value }),
        operation: request.op,
      },
      deferred: yield* Deferred.make<boolean, ControlError>(),
      waiters: 1,
    };

    pending.set(client.key, entry);
    yield* publish(frame).pipe(
      Effect.tapError(() => Effect.sync(() => pending.delete(client.key))),
    );
    yield* Effect.try(() => options.notifyAttention?.(window)).pipe(Effect.ignore);

    // The first socket may disconnect while another still waits on the same prompt.
    yield* Deferred.await(entry.deferred).pipe(
      Effect.timeoutOrElse({
        duration: options.approvalTimeout ?? "45 seconds",
        orElse: () => lock.withPermit(finish(entry, false)),
      }),
      Effect.ignore,
      Effect.forkIn(scope),
    );

    return Option.some(entry);
  }, lock.withPermit);

  const leave = Effect.fnUntraced(function* (entry: Pending) {
    entry.waiters--;

    if (entry.waiters === 0) yield* finish(entry, false);
  }, lock.withPermit);

  const authorize = Effect.fn("control.authorize")(function* (
    request: ControlRequest,
    client: NormalizedClient,
  ) {
    yield* Effect.acquireUseRelease(
      admit(request, client),
      (entry) =>
        Option.isSome(entry) ? Effect.asVoid(Deferred.await(entry.value.deferred)) : Effect.void,
      (entry) => (Option.isSome(entry) ? leave(entry.value) : Effect.void),
    );
  });

  const respondApproval = Effect.fn("control.respondApproval")(function* ({
    id,
    allow,
  }: ApprovalDecision) {
    const entry = [...pending.values()].find(({ prompt }) => prompt.id === id);

    if (!entry) return;

    if (allow) {
      yield* approveExternalClient(entry.client, "user");
      revoked.delete(entry.client.key);
    }

    yield* finish(entry, allow);
  }, lock.withPermit);

  const resolve = Effect.fnUntraced(function* (key: string, allow: boolean) {
    if (allow) revoked.delete(key);
    else revoked.add(key);

    const entry = pending.get(key);

    if (entry) yield* finish(entry, allow);
  }, lock.withPermit);

  const denyAll = lock.withPermit(
    Effect.gen(function* () {
      for (const entry of pending.values()) yield* Deferred.fail(entry.deferred, disabled());
      pending.clear();
      yield* replayApprovals;
    }),
  );

  return {
    authorize,
    respondApproval,
    replayApprovals,
    allow: (key: string) => resolve(key, true),
    deny: (key: string) => resolve(key, false),
    denyAll,
  };
});

interface Running {
  readonly scope: Scope.Closeable;
  readonly listener: ControlListener;
}

const warn = (error: WorkspaceError) =>
  Effect.logWarning("Desktop control unavailable", error.message);

const make = Effect.fnUntraced(function* (dir: string, host: AccessHost, options: ControlOptions) {
  const app = yield* AppState;
  const parent = yield* Effect.scope;
  const lifecycleLock = yield* Semaphore.make(1);
  const running = yield* Ref.make(Option.none<Running>());
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path | Crypto.Crypto>();
  const local = Effect.provideContext(Context.add(services, AppData, Option.some(dir)));
  const read = readExternalAccess.pipe(local);
  const approvals = yield* makeApprovals(host.board, options);

  const start = Effect.gen(function* () {
    if (Option.isSome(yield* Ref.get(running))) return;
    const scope = yield* Scope.fork(parent);

    const listener = yield* listenControl(dir, {
      ...host,
      authorize: (request, client) => approvals.authorize(request, client).pipe(local),
    }).pipe(
      Scope.provide(scope),
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
      Effect.mapError(({ message }) => new WorkspaceError({ message })),
    );

    yield* Scope.addFinalizer(scope, Ref.set(app.clearPresence, Effect.void));
    yield* Ref.set(app.clearPresence, listener.clearPresence);
    yield* Ref.set(running, Option.some({ scope, listener }));
  });

  const stop = Effect.gen(function* () {
    yield* approvals.denyAll;
    const current = yield* Ref.getAndSet(running, Option.none());

    if (Option.isSome(current)) yield* Scope.close(current.value.scope, Exit.void);
    yield* host.presence([]);
  });

  const setEnabled = Effect.fn("ControlAccess.setEnabled")(function* (enabled: boolean) {
    const next = yield* setExternalAccessEnabled(enabled).pipe(local);
    yield* enabled ? start : stop;

    return toExternalAccessSnapshot(next);
  }, lifecycleLock.withPermit);

  const disconnect = Effect.fnUntraced(function* (key: string) {
    yield* approvals.deny(key);
    const current = yield* Ref.get(running);

    if (Option.isSome(current)) yield* current.value.listener.disconnectClient(key);
  });

  const revokeClient = Effect.fn("ControlAccess.revokeClient")(function* (clientKey: string) {
    const next = yield* revokeExternalClient(clientKey).pipe(local);
    yield* disconnect(clientKey);

    return toExternalAccessSnapshot(next);
  }, lifecycleLock.withPermit);

  const ensureEnabledForConnect = Effect.fn("ControlAccess.ensureEnabledForConnect")(
    function* (agents: readonly AgentName[]) {
      yield* preapproveExternalAgents(agents, { enableIfOff: true }).pipe(local);

      for (const agent of agents) yield* approvals.allow(agent);
      yield* start;
    },
    lifecycleLock.withPermit,
    Effect.catch(warn),
  );

  const syncRevokedAgents = Effect.fn("ControlAccess.syncRevokedAgents")(
    function* (agents: readonly AgentName[]) {
      const state = yield* read;

      for (const agent of agents) {
        if (!state.approvedClients.some(({ key }) => key === agent)) yield* disconnect(agent);
      }
    },
    lifecycleLock.withPermit,
    Effect.catch(warn),
  );

  yield* read.pipe(
    Effect.flatMap((state) => (state.externalAccessEnabled ? start : Effect.void)),
    lifecycleLock.withPermit,
    Effect.catch(warn),
  );

  return {
    snapshot: Effect.map(read, toExternalAccessSnapshot),
    setEnabled,
    revokeClient,
    respondApproval: (decision: ApprovalDecision) =>
      approvals.respondApproval(decision).pipe(local, lifecycleLock.withPermit),
    replayApprovals: approvals.replayApprovals,
    ensureEnabledForConnect,
    syncRevokedAgents,
  };
});

export class ControlAccess extends Context.Service<
  ControlAccess,
  Effect.Success<ReturnType<typeof make>>
>()("cutfac/desktop/ControlAccess") {
  static readonly layer = (dir: string, host: AccessHost, options: ControlOptions = {}) =>
    Layer.effect(ControlAccess, make(dir, host, options));
}
