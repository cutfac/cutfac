import { expect } from "bun:test";

import { Effect, Fiber, FileSystem, Layer, Option, Queue, Ref } from "effect";
import type { BrowserWindow, WebContents, WebFrameMain } from "electron";

import { AppState } from "../electron/appState.ts";
import { changingWorkspace } from "../electron/boardDocument.ts";
import {
  acknowledgeShow,
  controlLayer,
  replayPresence,
  reportState,
} from "../electron/controlHost.ts";
import { Downloads } from "../electron/downloads.ts";
import { CONTROL_PRESENCE_CHANNEL, CONTROL_SHOW_CHANNEL } from "../electron/ipc.ts";
import { platform } from "../electron/platform.ts";
import { WorkspaceServer } from "../electron/workspaceServer.ts";
import { AppData } from "../src/core/appData.ts";
import { preapproveExternalAgents } from "../src/core/externalAccess.ts";
import { initWorkspace } from "../src/core/workspaceRoot.ts";
import { showControl } from "../src/desktopControl.ts";
import {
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
    ) => {
      if (args[0] === CONTROL_SHOW_CHANNEL)
        Queue.offerUnsafe(deliveries, { show: args[1], token: args[2] });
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

  // SAFETY: The host uses only these lifecycle checks, webContents and foreground methods.
  const window = {
    isDestroyed: () => false,
    isMinimized: () => false,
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
  yield* Layer.build(controlLayer(() => dir)).pipe(Effect.provideService(WorkspaceServer, server));

  const show = (id: string) =>
    showControl({ root, id, time: 0 }, { agent: "claude", client: { name: "Claude Code" } }).pipe(
      local,
    );

  return { fs, dir, app, server, frame, root, state, show, deliveries, foreground, presence };
});

it.live("direct show refuses missing items and only foregrounds an acknowledged delivery", () =>
  Effect.gen(function* () {
    const { root, show, state, deliveries, foreground, frame } = yield* board;
    yield* initWorkspace(root, { name: "Studio", paths: { items: "episodes" } });
    yield* Effect.flip(show("missing"));
    expect(yield* Queue.size(deliveries)).toBe(0);
    expect(foreground).toEqual([]);

    const pending = yield* Effect.forkChild(show("demo"));
    const delivery = yield* Queue.take(deliveries);
    expect(delivery.show).toEqual({ root, id: "demo", time: 0 });
    expect(foreground).toEqual([]);
    yield* acknowledgeShow(frame, delivery.token);
    expect(yield* Fiber.join(pending)).toEqual(state);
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
      expect((yield* Effect.flip(show(id))).message).toContain("Could not find that item");
      expect((yield* fs.readDirectory(root)).toSorted()).toEqual(original);
    }

    expect(yield* Queue.size(deliveries)).toBe(0);
    const pending = yield* Effect.forkChild(show("demo"));
    const delivery = yield* Queue.take(deliveries).pipe(Effect.timeout("2 seconds"));
    yield* acknowledgeShow(frame, delivery.token);
    expect(yield* Fiber.join(pending)).toEqual(state);
    expect((yield* fs.readDirectory(root)).toSorted()).toEqual(original);
  }),
);

it.live("returning to a workspace never replays or republishes its old presence sockets", () =>
  Effect.gen(function* () {
    const { dir, root, app, server, frame, state, presence } = yield* board;
    const next = Queue.take(presence).pipe(Effect.timeout("2 seconds"));

    const register = Effect.fnUntraced(function* (record: ControlPresence) {
      const socket = yield* dial(`${dir}/control/mcp.sock`).pipe(Effect.flatMap(Effect.fromOption));
      yield* socket.send(yield* writeRequest({ v: 1, op: "presence", ...record }));
      expect((yield* readResponse(yield* socket.next)).ok).toBe(true);

      return socket;
    });

    const switchTo = (folder: string) =>
      changingWorkspace(Ref.set(app.workspace, Option.some(folder))).pipe(
        Effect.andThen(
          reportState(frame, { ...state, workspace: { root: folder, name: "Studio" } }),
        ),
        Effect.provideService(WorkspaceServer, server),
      );

    const first = {
      root,
      agent: "claude",
      clientInfo: { name: "Client", version: "1" },
      working: true,
    };

    const socket = yield* register(first);
    expect(yield* next).toEqual([first]);
    yield* switchTo(`${dir}/other`);
    yield* switchTo(root);
    expect(yield* Ref.get(app.presence)).toEqual([]);
    expect((yield* Queue.clear(presence)).flat()).toEqual([]);
    yield* replayPresence.pipe(Effect.provideService(WorkspaceServer, server));
    expect(yield* next).toEqual([]);

    const second = { ...first, agent: "codex" };
    yield* Effect.scoped(register(second));
    expect(yield* next).toEqual([second]);
    expect(yield* next).toEqual([]);
    yield* socket.closed.pipe(Effect.timeout("2 seconds"));
  }),
);
