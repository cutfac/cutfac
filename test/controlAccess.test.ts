import { expect, mock } from "bun:test";

import {
  Context,
  type Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Queue,
  Ref,
  Scope,
} from "effect";
import { TestClock } from "effect/testing";
import type { BrowserWindow, WebContents, WebFrameMain } from "electron";

import { AppState } from "../electron/appState.ts";
import { ControlAccess } from "../electron/controlAccess.ts";
import { controlLayer, reportState } from "../electron/controlHost.ts";
import { APPROVAL_REQUESTS_CHANNEL, CONTROL_PRESENCE_CHANNEL } from "../electron/ipc.ts";
import { platform } from "../electron/platform.ts";
import { WorkspaceServer } from "../electron/workspaceServer.ts";
import { AppData } from "../src/core/appData.ts";
import {
  type ApprovalPrompt,
  preapproveExternalAgents,
  readExternalAccess,
} from "../src/core/externalAccess.ts";
import { makePresence, readControl } from "../src/desktopControl.ts";
import {
  type ControlClientMeta,
  type ControlPresence,
  readResponse,
  writeRequest,
} from "../src/desktopControlProtocol.ts";
import { dial } from "../src/desktopControlSocket.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(Layer.merge(platform, AppState.layer));

const root = "/studio";

const state = { workspace: { root, name: "Studio" }, tabs: [], focusedItem: null };

const editor = { client: { name: "My Editor", version: "1.2" } };

const required = "approval_required: Open Cutfac to allow this agent.";

const desktop = Effect.fnUntraced(function* (approvalTimeout: Duration.Input = "45 seconds") {
  const fs = yield* FileSystem.FileSystem;
  const app = yield* AppState;

  const dir = yield* fs.makeTempDirectoryScoped({
    directory: process.platform === "darwin" ? "/private/tmp" : "/tmp",
    prefix: "cf-access-",
  });

  const path = `${dir}/control/mcp.sock`;
  const local = Effect.provideService(AppData, Option.some(dir));
  const prompts = yield* Queue.unbounded<readonly ApprovalPrompt[]>();
  const presence = yield* Queue.unbounded<readonly ControlPresence[]>();
  const notifyAttention = mock();
  const origin = "http://localhost:1234";

  // SAFETY: The host checks the frame's URL and lifecycle, then sends these two board messages.
  const frame = {
    url: `${origin}/?playback=board`,
    detached: false,
    isDestroyed: () => false,
    send: (
      ...args:
        | [typeof APPROVAL_REQUESTS_CHANNEL, readonly ApprovalPrompt[]]
        | [typeof CONTROL_PRESENCE_CHANNEL, readonly ControlPresence[]]
    ) => {
      if (args[0] === APPROVAL_REQUESTS_CHANNEL) Queue.offerUnsafe(prompts, args[1]);
      else Queue.offerUnsafe(presence, args[1]);
    },
  } as WebFrameMain;

  // SAFETY: Only the active frame and these lifecycle flags are inspected for state and presence.
  const webContents = {
    mainFrame: frame,
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoadingMainFrame: () => false,
  } as WebContents;

  // SAFETY: These requests never foreground the window.
  const window = { isDestroyed: () => false, webContents } as BrowserWindow;

  const server = WorkspaceServer.of({
    active: Effect.succeedSome({
      url: origin,
      port: 1234,
      playbackId: "board",
      stop: Effect.void,
      kill: Effect.void,
    }),
    serve: () => Effect.die("unexpected workspace switch"),
    stop: Effect.void,
    kill: Effect.void,
    crashes: yield* Queue.unbounded<string>(),
  });

  yield* Ref.set(app.origin, origin);
  yield* Ref.set(app.workspace, Option.some(root));
  yield* Ref.set(app.window, Option.some(window));
  yield* reportState(frame, state).pipe(Effect.provideService(WorkspaceServer, server));

  const start = Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    const layer = controlLayer(() => dir, { approvalTimeout, notifyAttention });

    const context = yield* Layer.buildWithScope(layer, scope).pipe(
      Effect.provideService(WorkspaceServer, server),
    );

    return { access: Context.get(context, ControlAccess), stop: Scope.close(scope, Exit.void) };
  });

  const read = (meta: ControlClientMeta) => readControl(false, meta).pipe(local);
  const nextPrompts = Queue.take(prompts).pipe(Effect.timeout("2 seconds"));

  const prompt = Effect.gen(function* () {
    const records = yield* nextPrompts;
    expect(records).toHaveLength(1);

    return yield* Effect.fromOption(Option.fromUndefinedOr(records[0]));
  });

  const register = Effect.fnUntraced(function* (agent: string, name: string) {
    const socket = yield* dial(path).pipe(Effect.flatMap(Effect.fromOption));
    const record = { root, agent, clientInfo: { name, version: "1" }, working: true };
    yield* socket.send(yield* writeRequest({ v: 1, op: "presence", ...record }));
    const response = yield* readResponse(yield* socket.next.pipe(Effect.timeout("2 seconds")));
    expect(response.ok).toBe(true);

    return { record, socket, closed: socket.closed.pipe(Effect.timeout("2 seconds")) };
  });

  return {
    app,
    local,
    start,
    read,
    register,
    listening: fs.exists(path),
    prompt,
    prompts,
    nextPrompts,
    nextPresence: Queue.take(presence).pipe(Effect.timeout("2 seconds")),
    notifyAttention,
  };
});

it.live(
  "turning access off closes the socket and prompts, survives restart and keeps approvals",
  () =>
    Effect.gen(function* () {
      const board = yield* desktop();
      const { access, stop } = yield* board.start;
      expect(yield* board.listening).toBe(true);
      yield* preapproveExternalAgents(["claude"]).pipe(board.local);
      const active = yield* board.register("claude", "Claude Code");
      expect(yield* board.nextPresence).toEqual([active.record]);
      const waiting = yield* Effect.forkChild(board.read(editor));
      const { id } = yield* board.prompt;
      expect((yield* access.setEnabled(false)).enabled).toBe(false);
      yield* active.closed;
      yield* Effect.flip(Fiber.join(waiting)).pipe(Effect.timeout("2 seconds"));
      expect(yield* board.listening).toBe(false);
      expect(yield* board.nextPresence).toEqual([]);
      expect(yield* Ref.get(board.app.presence)).toEqual([]);
      expect(yield* board.nextPrompts).toEqual([]);
      yield* access.respondApproval({ id, allow: true });
      yield* stop;

      const restarted = yield* board.start;
      expect(yield* restarted.access.snapshot).toMatchObject({
        enabled: false,
        approvedClients: [{ key: "claude" }],
      });
      expect(yield* board.listening).toBe(false);
      yield* restarted.access.setEnabled(true);
      expect(yield* board.read({ agent: "claude" })).toEqual(state);
    }),
);

it.live("connecting while off starts the listener and accepts the agent and its client alias", () =>
  Effect.gen(function* () {
    const board = yield* desktop();
    const { access } = yield* board.start;
    yield* access.setEnabled(false);
    yield* access.ensureEnabledForConnect(["claude"]);
    expect(yield* access.snapshot).toMatchObject({
      enabled: true,
      approvedClients: [{ key: "claude", source: "preapproved" }],
    });
    expect(yield* board.read({ client: { name: "Claude Code" } })).toEqual(state);
    expect(yield* board.read({ agent: "claude" })).toEqual(state);
    expect(board.notifyAttention).not.toHaveBeenCalled();
  }),
);

it.live(
  "reconnecting in Settings dismisses the agent's prompt and admits its waiting request",
  () =>
    Effect.gen(function* () {
      const board = yield* desktop();
      const { access } = yield* board.start;
      yield* access.ensureEnabledForConnect(["claude"]);
      yield* access.revokeClient("claude");
      const request = yield* Effect.forkChild(board.read({ client: { name: "Claude Code" } }));
      expect((yield* board.prompt).clientKey).toBe("claude");
      yield* access.ensureEnabledForConnect(["codex", "claude"]);
      expect(yield* Queue.poll(board.prompts)).toEqual(Option.some([]));
      expect(yield* Fiber.join(request).pipe(Effect.timeout("2 seconds"))).toEqual(state);
    }),
);

it.live("an active presence socket cannot request approval under another client's key", () =>
  Effect.gen(function* () {
    const board = yield* desktop();
    const { access } = yield* board.start;
    yield* access.ensureEnabledForConnect(["claude"]);
    const { socket, record, closed } = yield* board.register("claude", "Claude Code");
    expect(yield* board.nextPresence).toEqual([record]);
    yield* socket.send(yield* writeRequest({ ...record, v: 1, op: "presence", agent: "codex" }));

    const response = yield* socket.next.pipe(
      Effect.flatMap(readResponse),
      Effect.raceFirst(board.prompt),
    );

    expect(response).toMatchObject({ ok: false });
    yield* closed;
    expect(yield* board.nextPresence).toEqual([]);
    expect(board.notifyAttention).not.toHaveBeenCalled();
  }),
);

it.effect.each([{ outcome: "denial" }, { outcome: "timeout" }, { outcome: "revocation" }])(
  "idle presence does not prompt or request attention again after $outcome",
  ({ outcome }) =>
    Effect.gen(function* () {
      const board = yield* desktop();
      const { access } = yield* board.start;
      yield* access.ensureEnabledForConnect(["codex"]);
      const publish = yield* makePresence.pipe(board.local);

      const idle = {
        root,
        agent: "claude",
        clientInfo: { name: "Claude Code", version: "1" },
        working: false,
      };

      yield* publish(idle);
      const { id } = yield* board.prompt;

      if (outcome === "timeout") yield* TestClock.adjust("45 seconds");
      else yield* access.respondApproval({ id, allow: outcome === "revocation" });

      expect(yield* board.nextPrompts).toEqual([]);

      if (outcome === "revocation") {
        expect(yield* board.nextPresence).toEqual([idle]);
        yield* access.revokeClient("claude");
        expect(yield* board.nextPresence).toEqual([]);
      }

      // Let the real socket process the response and any reconnect around the virtual clock step.
      yield* board.read({ agent: "codex" });
      yield* TestClock.adjust("6 seconds");
      yield* board.read({ agent: "codex" });
      expect(yield* Queue.size(board.prompts)).toBe(0);
      expect(board.notifyAttention).toHaveBeenCalledTimes(1);
    }),
);

it.live("one replayable prompt admits concurrent requests without blocking approved clients", () =>
  Effect.gen(function* () {
    const board = yield* desktop();
    const { access } = yield* board.start;
    yield* preapproveExternalAgents(["codex"]).pipe(board.local);
    const first = yield* Effect.forkChild(board.read(editor));
    const second = yield* Effect.forkChild(board.read(editor));
    const prompt = yield* board.prompt;
    expect(prompt).toMatchObject({
      clientKey: "client:my editor",
      label: "My Editor",
      version: "1.2",
      operation: "state",
    });
    expect(yield* board.read({ agent: "codex" }).pipe(Effect.timeout("2 seconds"))).toEqual(state);
    yield* access.replayApprovals;
    expect(yield* board.nextPrompts).toEqual([prompt]);
    yield* access.respondApproval({ id: prompt.id, allow: true });
    expect(yield* board.nextPrompts).toEqual([]);
    expect(yield* Fiber.join(first)).toEqual(state);
    expect(yield* Fiber.join(second)).toEqual(state);
    expect((yield* readExternalAccess.pipe(board.local)).approvedClients).toContainEqual(
      expect.objectContaining({ key: "client:my editor", source: "user" }),
    );
    expect(yield* board.read(editor)).toEqual(state);
    expect(yield* Queue.size(board.prompts)).toBe(0);
    expect(board.notifyAttention).toHaveBeenCalledTimes(1);
  }),
);

it.live("timeouts dismiss the prompt, return actionable errors and ignore late approvals", () =>
  Effect.gen(function* () {
    const board = yield* desktop("80 millis");
    const { access } = yield* board.start;
    const request = yield* Effect.forkChild(board.read(editor));
    const { id } = yield* board.prompt;
    const error = yield* Effect.flip(Fiber.join(request));
    expect(error.message).toBe(required);
    expect(error.unavailable).toBeUndefined();
    expect(yield* board.nextPrompts).toEqual([]);
    yield* access.respondApproval({ id, allow: true });
    expect((yield* access.snapshot).approvedClients).toEqual([]);
  }),
);

it.live("disconnect dismisses an unanswered prompt; a missing board refuses without waiting", () =>
  Effect.gen(function* () {
    const board = yield* desktop();
    yield* board.start;
    const pending = yield* Effect.forkChild(board.read(editor));
    yield* board.prompt;
    yield* Fiber.interrupt(pending);
    expect(yield* board.nextPrompts).toEqual([]);
    yield* Ref.set(board.app.window, Option.none());
    const error = yield* Effect.flip(board.read(editor)).pipe(Effect.timeout("2 seconds"));
    expect(error.message).toBe(required);
    expect(board.notifyAttention).toHaveBeenCalledTimes(1);
  }),
);

it.live("revoke drops only matching presence, requires consent again and honors a denial", () =>
  Effect.gen(function* () {
    const board = yield* desktop();
    const { access } = yield* board.start;
    yield* preapproveExternalAgents(["claude", "codex"]).pipe(board.local);
    const first = yield* board.register("wrapper", "Claude Code");
    expect(yield* board.nextPresence).toEqual([first.record]);
    const other = yield* board.register("codex", "Codex");
    expect(yield* board.nextPresence).toEqual([first.record, other.record]);
    const revoked = yield* access.revokeClient("claude");
    expect(revoked.approvedClients.map(({ key }) => key)).toEqual(["codex"]);
    yield* first.closed;
    expect(yield* board.nextPresence).toEqual([other.record]);

    const request = yield* Effect.forkChild(board.read({ agent: "claude" }));
    const prompt = yield* board.prompt;
    expect(prompt.clientKey).toBe("claude");
    yield* access.respondApproval({ id: prompt.id, allow: false });
    expect((yield* Effect.flip(Fiber.join(request))).message).toBe(required);
    expect(yield* board.nextPrompts).toEqual([]);

    yield* preapproveExternalAgents([], { revokeOffAgents: ["codex"] }).pipe(board.local);
    yield* access.syncRevokedAgents(["codex"]);
    yield* other.closed;
    expect(yield* board.nextPresence).toEqual([]);
  }),
);
