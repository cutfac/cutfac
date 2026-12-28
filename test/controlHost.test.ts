import { expect } from "bun:test";

import { Context, Deferred, Effect, Fiber, FileSystem, Layer, Option, Queue, Ref } from "effect";
import { TestClock } from "effect/testing";
import type { BrowserWindow, WebContents, WebFrameMain } from "electron";

import { AppState } from "../electron/appState.ts";
import { changingWorkspace } from "../electron/boardDocument.ts";
import { ControlAccess } from "../electron/controlAccess.ts";
import {
  acknowledgeShow,
  controlLayer,
  replayPresence,
  reportState,
} from "../electron/controlHost.ts";
import { Downloads } from "../electron/downloads.ts";
import {
  APPROVAL_REQUESTS_CHANNEL,
  CONTROL_PRESENCE_CHANNEL,
  CONTROL_SHOW_CHANNEL,
} from "../electron/ipc.ts";
import { platform } from "../electron/platform.ts";
import { WorkspaceServer } from "../electron/workspaceServer.ts";
import { AppData } from "../src/core/appData.ts";
import {
  type ApprovalPrompt,
  preapproveExternalAgents,
  setExternalAccessEnabled,
} from "../src/core/externalAccess.ts";
import { initWorkspace } from "../src/core/workspaceRoot.ts";
import {
  listWorkspacesControl,
  showControl,
  switchWorkspaceControl,
} from "../src/desktopControl.ts";
import {
  type ControlClientMeta,
  type ControlPresence,
  type ControlShow,
  readResponse,
  writeRequest,
} from "../src/desktopControlProtocol.ts";
import { dial } from "../src/desktopControlSocket.ts";
import { testEffect } from "./effect.ts";

const downloads = Downloads.layer({
  downloads: () => "",
  choose: () => Effect.succeedNone,
  reveal() {},
});

const it = testEffect(downloads.pipe(Layer.provideMerge(Layer.merge(platform, AppState.layer))));

const board = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const app = yield* AppState;

  const dir = yield* fs.makeTempDirectoryScoped({
    directory: process.platform === "darwin" ? "/private/tmp" : "/tmp",
    prefix: "cf-board-",
  });

  const root = `${dir}/work`;
  yield* fs.makeDirectory(`${root}/episodes/demo`, { recursive: true });
  yield* fs.writeFileString(`${root}/episodes/demo/item.yaml`, "title: Demo\n");

  const deliveries = yield* Queue.unbounded<{ show: ControlShow; token: string }>();
  const presence = yield* Queue.unbounded<readonly ControlPresence[]>();
  const approvals = yield* Queue.unbounded<readonly ApprovalPrompt[]>();
  const foreground: string[] = [];
  const origin = "http://localhost:1234";

  // SAFETY: The host only reads this frame's URL and lifecycle and sends IPC to it.
  const frame = {
    url: `${origin}/?playback=board`,
    detached: false,
    isDestroyed: () => false,
    send: (
      ...args:
        | [typeof CONTROL_SHOW_CHANNEL, ControlShow, string]
        | [typeof CONTROL_PRESENCE_CHANNEL, readonly ControlPresence[]]
        | [typeof APPROVAL_REQUESTS_CHANNEL, readonly ApprovalPrompt[]]
    ) => {
      if (args[0] === CONTROL_SHOW_CHANNEL)
        Queue.offerUnsafe(deliveries, { show: args[1], token: args[2] });
      else if (args[0] === APPROVAL_REQUESTS_CHANNEL) Queue.offerUnsafe(approvals, args[1]);
      else Queue.offerUnsafe(presence, args[1]);
    },
  } as WebFrameMain;

  // SAFETY: The host only inspects the current frame and these lifecycle flags.
  const webContents = {
    mainFrame: frame,
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoadingMainFrame: () => false,
  } as WebContents;

  let minimized = true;

  // SAFETY: The host uses only these lifecycle checks, webContents and foreground methods.
  const window = {
    isDestroyed: () => false,
    isMinimized: () => minimized,
    restore: () => {
      minimized = false;
      foreground.push("restore");
    },
    webContents,
    show: () => {
      foreground.push("show");
    },
    focus: () => {
      foreground.push("focus");
    },
  } as BrowserWindow;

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

  const state = { workspace: { root, name: "Studio" }, tabs: [], focusedItem: null };
  yield* Ref.set(app.origin, origin);
  yield* Ref.set(app.workspace, Option.some(root));
  yield* Ref.set(app.window, Option.some(window));
  yield* reportState(frame, state).pipe(Effect.provideService(WorkspaceServer, server));
  const local = Effect.provideService(AppData, Option.some(dir));
  yield* preapproveExternalAgents(["claude", "codex"]).pipe(local);

  const context = yield* Layer.build(controlLayer(() => dir)).pipe(
    Effect.provideService(WorkspaceServer, server),
  );

  const access = Context.get(context, ControlAccess);

  const show = (input: Omit<ControlShow, "root">) =>
    showControl({ root, ...input }, { agent: "claude", client: { name: "Claude Code" } }).pipe(
      local,
    );

  const register = Effect.fnUntraced(function* (record: ControlPresence) {
    const socket = yield* dial(`${dir}/control/mcp.sock`).pipe(Effect.flatMap(Effect.fromOption));
    yield* socket.send(yield* writeRequest({ v: 1, op: "presence", ...record }));
    expect((yield* readResponse(yield* socket.next)).ok).toBe(true);

    return socket;
  });

  return {
    fs,
    dir,
    app,
    server,
    frame,
    root,
    state,
    show,
    deliveries,
    foreground,
    presence,
    local,
    approvals,
    access,
    register,
  };
});

it.live("listing and switching require approval and respect disabled access on a live socket", () =>
  Effect.gen(function* () {
    const { local, approvals, access, root } = yield* board;
    yield* initWorkspace(root, { name: "Studio" });
    const next = Queue.take(approvals).pipe(Effect.timeout("2 seconds"));

    const operations = (meta: ControlClientMeta) => [
      {
        operation: "list_workspaces",
        request: listWorkspacesControl(meta).pipe(local, Effect.asVoid),
      },
      {
        operation: "switch_workspace",
        request: switchWorkspaceControl(root, meta).pipe(local, Effect.asVoid),
      },
    ];

    for (const { operation, request } of operations({ client: { name: "Editor" } })) {
      const pending = yield* Effect.forkChild(Effect.flip(request));
      const prompt = yield* Effect.fromOption(Option.fromUndefinedOr((yield* next)[0]));
      expect(prompt).toMatchObject({ operation, label: "Editor" });
      yield* access.respondApproval({ id: prompt.id, allow: false });
      expect((yield* Fiber.join(pending)).message).toContain("approval_required");
      expect(yield* next).toEqual([]);
    }

    yield* setExternalAccessEnabled(false).pipe(local);

    for (const { request } of operations({ agent: "codex" })) {
      expect((yield* Effect.flip(request)).message).toContain("External access is turned off");
    }
  }),
);

it.live(
  "the workspace list reconciles stale library flags and includes an outside active root",
  () =>
    Effect.gen(function* () {
      const { app, dir, local, root } = yield* board;
      const known = { root: `${dir}/other`, name: "Library project", active: true };
      yield* Ref.set(app.listWorkspaces, Effect.succeed([known, known]));
      const list = listWorkspacesControl({ agent: "codex" }).pipe(local);
      expect(yield* list).toEqual([
        { ...known, active: false },
        { root, name: "work", active: true },
      ]);
      yield* Ref.set(app.workspace, Option.some(`${known.root}/`));
      expect(yield* list).toEqual([known]);
      yield* Ref.set(app.workspace, Option.none());
      expect(yield* list).toEqual([{ ...known, active: false }]);
    }),
);

it.live("a presence connection cannot be reused to list or switch workspaces", () =>
  Effect.gen(function* () {
    const { root, register } = yield* board;
    const agent = "claude";

    for (const request of [
      { v: 1, op: "list_workspaces", agent },
      { v: 1, op: "switch_workspace", agent, root },
    ] as const) {
      const socket = yield* register({
        root,
        agent,
        clientInfo: { name: "Client", version: "1" },
        working: true,
      });

      yield* socket.send(yield* writeRequest(request));
      expect(yield* readResponse(yield* socket.next)).toMatchObject({
        ok: false,
        message: "Expected a presence update.",
      });
    }
  }),
);

it.live("switching never initializes or migrates folders, or follows linked roots or configs", () =>
  Effect.gen(function* () {
    const { app, fs, dir, local, root } = yield* board;
    const valid = `${dir}/other`;
    const missing = `${dir}/missing`;
    const legacy = `${dir}/legacy`;
    const linked = `${dir}/link`;
    const parent = `${dir}/parent`;
    const config = `${dir}/config`;
    yield* initWorkspace(valid, { name: "Other" });
    yield* fs.makeDirectory(legacy);
    yield* fs.writeFileString(`${legacy}/factory.yaml`, "name: Legacy\n");
    yield* fs.symlink(valid, linked);
    yield* fs.symlink(dir, parent);
    yield* fs.makeDirectory(config);
    yield* fs.symlink(`${valid}/cutfac.yaml`, `${config}/cutfac.yaml`);

    const attempts = yield* Ref.make<readonly string[]>([]);
    yield* Ref.set(app.switchWorkspace, (target) =>
      Ref.update(attempts, (all) => [...all, target]).pipe(Effect.as(false)),
    );

    const refused = (target: string) =>
      Effect.flip(switchWorkspaceControl(target, { agent: "codex" }).pipe(local));

    for (const target of [missing, root, legacy, linked, `${parent}/other`, config]) {
      expect((yield* refused(target)).message).toContain("cutfac.yaml");
    }

    expect(yield* fs.exists(missing)).toBe(false);
    expect(yield* fs.exists(`${root}/cutfac.yaml`)).toBe(false);
    expect(yield* fs.readDirectory(legacy)).toEqual(["factory.yaml"]);
    yield* Ref.set(app.switching, true);
    expect((yield* refused(valid)).message).toContain("already switching");
    expect(yield* Ref.get(attempts)).toEqual([]);
    yield* Ref.set(app.switching, false);
    expect((yield* refused(valid)).message).toContain(
      `Could not switch Cutfac to workspace ${valid}`,
    );
    expect(yield* Ref.get(attempts)).toEqual([valid]);
  }),
);

it.effect("switching to the active root waits for its first board snapshot without reopening", () =>
  Effect.gen(function* () {
    const { root, app, frame, state, server, local } = yield* board;
    yield* initWorkspace(root, { name: "Studio" });
    yield* Ref.set(app.snapshot, Option.none());
    const checked = yield* Deferred.make<void>();
    const window = yield* Effect.fromOption(yield* Ref.get(app.window));
    window.webContents.isLoadingMainFrame = () => {
      Deferred.doneUnsafe(checked, Effect.void);

      return false;
    };

    const pending = yield* switchWorkspaceControl(root, { agent: "codex" }).pipe(
      local,
      Effect.forkChild,
    );

    yield* Deferred.await(checked);
    yield* reportState(frame, state).pipe(Effect.provideService(WorkspaceServer, server));
    yield* TestClock.adjust("100 millis");
    expect(yield* Fiber.join(pending)).toEqual(state);
  }),
);

it.effect.each([
  { scenario: "stale board", duration: "10 seconds", message: "board to be ready" },
  { scenario: "stalled switch", duration: "20 seconds", message: "Cutfac to switch workspaces" },
] as const)(
  "a $scenario times out rather than returning the old state",
  ({ scenario, duration, message }) =>
    Effect.gen(function* () {
      const { app, dir, local } = yield* board;
      const target = `${dir}/other`;
      yield* initWorkspace(target, { name: "Other" });
      const started = yield* Deferred.make<void>();
      yield* Ref.set(app.switchWorkspace, () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(scenario === "stale board" ? Effect.succeed(true) : Effect.never),
        ),
      );

      const pending = yield* switchWorkspaceControl(target, { agent: "codex" }).pipe(
        local,
        Effect.flip,
        Effect.forkChild,
      );

      yield* Deferred.await(started);
      yield* TestClock.adjust(duration);
      expect((yield* Fiber.join(pending)).message).toContain(message);
    }),
);

it.live("item navigation only foregrounds after acknowledgement with explicit focus", () =>
  Effect.gen(function* () {
    const { root, show, state, deliveries, foreground, frame } = yield* board;
    yield* initWorkspace(root, { name: "Studio", paths: { items: "episodes" } });
    yield* Effect.flip(show({ id: "missing", focus: true }));
    expect(yield* Queue.size(deliveries)).toBe(0);
    expect(foreground).toEqual([]);

    for (const input of [{ id: "demo" }, { id: "demo", time: 0, focus: true }]) {
      const pending = yield* Effect.forkChild(show(input));
      const delivery = yield* Queue.take(deliveries).pipe(Effect.timeout("2 seconds"));
      expect(delivery.show).toEqual({ root, ...input });
      expect(foreground).toEqual([]);
      yield* acknowledgeShow(frame, delivery.token);
      expect(yield* Fiber.join(pending)).toEqual(state);
      expect(foreground).toEqual(input.focus ? ["restore", "show", "focus"] : []);
    }
  }),
);

it.live("show without an item foregrounds by default unless focus is false", () =>
  Effect.gen(function* () {
    const { show, state, foreground } = yield* board;
    expect(yield* show({ focus: false })).toEqual(state);
    expect(foreground).toEqual([]);
    expect(yield* show({})).toEqual(state);
    expect(foreground).toEqual(["restore", "show", "focus"]);
    foreground.length = 0;
    expect(yield* show({ focus: true })).toEqual(state);
    expect(foreground).toEqual(["show", "focus"]);
  }),
);

it.live("show checks legacy items without migrating the workspace, even on refusal", () =>
  Effect.gen(function* () {
    const { fs, dir, root, show, state, deliveries, frame } = yield* board;
    yield* fs.writeFileString(`${root}/factory.yaml`, "name: Studio\npaths:\n  items: episodes\n");
    yield* fs.makeDirectory(`${root}/.factory`);
    yield* fs.makeDirectory(`${root}/episodes/escape`);
    yield* fs.writeFileString(`${dir}/outside.yaml`, "title: Outside\n");
    yield* fs.symlink(`${dir}/outside.yaml`, `${root}/episodes/escape/item.yaml`);

    const original = [".factory", "episodes", "factory.yaml"];

    for (const id of ["missing", "escape"]) {
      expect((yield* Effect.flip(show({ id }))).message).toContain("Could not find that item");
      expect((yield* fs.readDirectory(root)).toSorted()).toEqual(original);
    }

    expect(yield* Queue.size(deliveries)).toBe(0);
    const pending = yield* Effect.forkChild(show({ id: "demo" }));
    const delivery = yield* Queue.take(deliveries).pipe(Effect.timeout("2 seconds"));
    yield* acknowledgeShow(frame, delivery.token);
    expect(yield* Fiber.join(pending)).toEqual(state);
    expect((yield* fs.readDirectory(root)).toSorted()).toEqual(original);
  }),
);

it.live(
  "switch waits for the new board, clearing old presence without blocking or replaying it",
  () =>
    Effect.gen(function* () {
      const { dir, root, app, server, frame, state, presence, register, local } = yield* board;
      const other = `${dir}/other`;
      yield* initWorkspace(root, { name: "Studio" });
      yield* initWorkspace(other, { name: "Other" });
      const next = Queue.take(presence).pipe(Effect.timeout("2 seconds"));
      const services = yield* Effect.context<AppState | Downloads>();
      const opened = yield* Deferred.make<string>();
      yield* Ref.set(app.switchWorkspace, (folder) =>
        changingWorkspace(Ref.set(app.workspace, Option.some(folder))).pipe(
          Effect.provideContext(services),
          Effect.andThen(Deferred.succeed(opened, folder)),
        ),
      );

      const switchTo = (folder: string) =>
        switchWorkspaceControl(folder, { agent: "codex" }).pipe(local, Effect.timeout("2 seconds"));

      const first = {
        root,
        agent: "claude",
        clientInfo: { name: "Client", version: "1" },
        working: true,
      };

      const socket = yield* register(first);
      expect(yield* next).toEqual([first]);
      expect(yield* switchTo(root)).toEqual(state);
      expect(yield* Ref.get(app.presence)).toEqual([first]);
      const pending = yield* Effect.forkChild(switchTo(other));
      expect(yield* Deferred.await(opened).pipe(Effect.timeout("2 seconds"))).toBe(other);
      yield* socket.closed.pipe(Effect.timeout("2 seconds"));
      expect(yield* next).toEqual([]);
      const target = { ...state, workspace: { root: other, name: "Other" }, tabs: ["new-item"] };
      yield* reportState(frame, target).pipe(Effect.provideService(WorkspaceServer, server));
      expect(yield* Fiber.join(pending)).toEqual(target);

      yield* changingWorkspace(Ref.set(app.workspace, Option.some(root)));
      yield* reportState(frame, state).pipe(Effect.provideService(WorkspaceServer, server));
      expect(yield* Ref.get(app.presence)).toEqual([]);
      expect((yield* Queue.clear(presence)).flat()).toEqual([]);
      yield* replayPresence.pipe(Effect.provideService(WorkspaceServer, server));
      expect(yield* next).toEqual([]);

      const second = { ...first, agent: "codex" };
      yield* Effect.scoped(register(second));
      expect(yield* next).toEqual([second]);
      expect(yield* next).toEqual([]);
    }),
);
