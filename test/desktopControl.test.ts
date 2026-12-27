import { expect } from "bun:test";
import { createConnection } from "node:net";

import { BunServices } from "@effect/platform-bun";
import { Effect, Fiber, FileSystem, Layer, Option, Queue, Ref, Scope } from "effect";
import { type ChildProcess, ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";

import { listenControl } from "../electron/controlSocket.ts";
import { AppData } from "../src/core/appData.ts";
import {
  DesktopLaunch,
  launchPackagedDesktop,
  makePresence,
  readControl,
  showControl,
} from "../src/desktopControl.ts";
import {
  ControlError,
  type ControlPresence,
  type ControlShow,
  readRequest,
  readResponse,
  writeRequest,
  writeResponse,
} from "../src/desktopControlProtocol.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

const root = "/studio";

const state = { workspace: { root, name: "작업실" }, tabs: ["demo/clip"], focusedItem: null };

const focused = {
  ...state,
  focusedItem: "demo/clip",
  playhead: 1.25,
  selection: { range: { from: 1, until: 3 }, cuts: ["opening", "door"], items: ["note"] },
} as const;

const working = {
  v: 1,
  op: "presence",
  root,
  agent: "codex",
  clientInfo: { name: "Codex", version: "1" },
  working: true,
} as const;

it.effect(
  "v1 carries optional caller identity and working activity alongside legacy requests",
  () =>
    Effect.gen(function* () {
      const client = working.clientInfo;

      for (const request of [
        { v: 1, op: "state" },
        { v: 1, op: "state", agent: "codex" },
        { v: 1, op: "state", client: { name: "Editor" } },
        { v: 1, op: "state", client, agent: "codex" },
        { v: 1, op: "show", root, client, agent: "codex", id: "demo/clip", time: 0 },
        working,
        { ...working, activity: "Rendering", itemId: "demo/clip" },
        { ...working, working: false },
      ] as const) {
        expect(yield* readRequest(yield* writeRequest(request))).toEqual(request);
      }
    }),
);

it.effect("v1 rejects idle details, malformed or unsafe activity, and excess client fields", () =>
  Effect.gen(function* () {
    for (const request of [
      { ...working, working: false, activity: "Rendering" },
      { ...working, working: false, itemId: "demo/clip" },
      { ...working, activity: "bad\nactivity" },
      { ...working, activity: "x".repeat(121) },
      { ...working, activity: "  " },
      { ...working, itemId: "demo/../clip" },
      { ...working, itemId: "/absolute" },
      { ...working, extra: true },
      { v: 1, op: "show", root, client: { name: "Editor", extra: true } },
      { v: 1, op: "state", agent: "bad\0agent" },
      { v: 1, op: "state", client: { name: "Editor", version: "x".repeat(129) } },
      { v: 1, op: "state", client: working.clientInfo, extra: true },
    ] as const) {
      yield* Effect.flip(readRequest(JSON.stringify(request)));
      yield* Effect.flip(writeRequest(request));
    }
  }),
);

it.effect("v1 accepts legacy snapshots, explicit absence, point selections and time spans", () =>
  Effect.gen(function* () {
    for (const snapshot of [
      state,
      { ...state, playhead: null, selection: null },
      { ...focused, playhead: 0, selection: { range: { from: 0, until: 0 } } },
      focused,
    ]) {
      const response = { v: 1, ok: true, state: snapshot } as const;
      expect(yield* readResponse(JSON.stringify(response))).toEqual(response);
    }
  }),
);

it.effect("v1 rejects invalid focused state and excess fields at every selection depth", () =>
  Effect.gen(function* () {
    const { selection } = focused;

    for (const invalid of [
      { ...focused, playhead: -1 },
      { ...focused, selection: { range: { from: 2, until: 1 } } },
      { ...focused, selection: {} },
      { ...focused, selection: { cuts: ["a", "a"] } },
      { ...focused, selection: { items: [" "] } },
      { ...state, playhead: 0 },
      { ...state, selection },
      { ...focused, extra: true },
      { ...focused, selection: { ...selection, extra: true } },
      { ...focused, selection: { range: { ...selection.range, extra: true } } },
    ] as const) {
      const response = { v: 1, ok: true, state: invalid } as const;
      yield* Effect.flip(readResponse(JSON.stringify(response)));
      yield* Effect.flip(writeResponse(response));
    }

    yield* Effect.flip(writeResponse({ v: 1, ok: true, state: { ...focused, playhead: NaN } }));
  }),
);

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  const dir = yield* fs.makeTempDirectoryScoped({
    directory: process.platform === "darwin" ? "/private/tmp" : "/tmp",
    prefix: "cf-control-",
  });

  const folder = `${dir}/control`;
  const socket = `${folder}/mcp.sock`;
  const shown: ControlShow[] = [];
  const changes = yield* Queue.unbounded<readonly ControlPresence[]>();

  const listen = listenControl(dir, {
    state: Effect.succeed(state),
    show: (input) =>
      Effect.sync(() => {
        shown.push(input);
      }),
    presence: (records) => Queue.offer(changes, records).pipe(Effect.asVoid),
  });

  return {
    fs,
    dir,
    folder,
    socket,
    listen,
    shown,
    changes,
    local: Effect.provideService(AppData, Option.some(dir)),
  };
});

it.effect("the packaged macOS launcher asks the app to open in the background", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<readonly ChildProcess.Command[]>([]);

    const spawner = Layer.mock(ChildProcessSpawner.ChildProcessSpawner, {
      exitCode: (command) =>
        Ref.update(calls, (all) => [...all, command]).pipe(
          Effect.as(ChildProcessSpawner.ExitCode(0)),
        ),
    });

    yield* launchPackagedDesktop.pipe(Effect.provideContext(yield* Layer.build(spawner)));
    expect(yield* Ref.get(calls)).toMatchObject([
      {
        command: "/usr/bin/open",
        args: ["-g", "-b", "com.cutfac.app", "--args", "--background-launch"],
      },
    ]);
  }),
);

it.live("an unnamed workspace publishes the focused playhead and selection over the socket", () =>
  Effect.gen(function* () {
    const { dir, local } = yield* fixture;
    const unnamed = { ...focused, workspace: { root, name: "" } };

    yield* listenControl(dir, {
      state: Effect.succeed(unnamed),
      show: () => Effect.void,
      presence: () => Effect.void,
    });

    expect(yield* readControl(false).pipe(local)).toEqual(unnamed);
  }),
);

it.live(
  "cold launch waits for the board, but a reachable app with no workspace fails directly",
  () =>
    Effect.gen(function* () {
      const { dir, local } = yield* fixture;
      const ready = yield* Ref.make(false);
      const message = "No active Cutfac workspace is ready. Open a workspace and try again.";

      const launch = listenControl(dir, {
        state: Effect.gen(function* () {
          if (!(yield* Ref.getAndSet(ready, true))) return yield* new ControlError({ message });

          return state;
        }),
        show: () => Effect.void,
        presence: () => Effect.void,
      }).pipe(Scope.provide(yield* Effect.scope), Effect.asVoid);

      const read = readControl(true).pipe(local, Effect.provideService(DesktopLaunch, launch));
      expect(yield* read).toEqual(state);
      yield* Ref.set(ready, false);
      expect((yield* Effect.flip(read)).message).toBe(message);
      yield* Ref.set(ready, false);
      const notReady = yield* Effect.flip(readControl(false).pipe(local));
      expect(notReady.message).toBe(message);
      expect(notReady.unavailable).toBeUndefined();
    }),
);

it.effect("a launch that never brings up the socket gives manual startup instructions", () =>
  Effect.gen(function* () {
    const { local } = yield* fixture;

    const reading = yield* readControl(true).pipe(
      local,
      Effect.provideService(DesktopLaunch, Effect.void),
      Effect.flip,
      Effect.forkChild,
    );

    yield* TestClock.adjust("10 seconds");
    const error = yield* Fiber.join(reading);
    expect(error.message).toContain("bun run desktop:dev");
    expect(error.unavailable).toBe(true);
  }),
);

const raw = (path: string, line: string) =>
  Effect.callback<string, Error>((resume) => {
    const chunks: Buffer[] = [];
    const socket = createConnection(path, () => socket.write(`${line}\n`));
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.once("error", (error) => resume(Effect.fail(error)));
    socket.once("close", () => resume(Effect.succeed(Buffer.concat(chunks).toString())));

    return Effect.sync(() => socket.destroy());
  }).pipe(Effect.timeout("2 seconds"));

it.live(
  "only valid, matching v1 requests reach the board; the byte limit excludes the newline",
  () =>
    Effect.gen(function* () {
      const { socket, listen, shown, local, changes } = yield* fixture;
      yield* listen;
      const show = { v: 1, op: "show", root };

      const presence = {
        v: 1,
        op: "presence",
        agent: "A",
        working: true,
        clientInfo: { name: "B", version: "1" },
        root,
      };

      for (const line of [
        "{",
        ...[
          { ...show, v: 2 },
          { ...show, op: "delete" },
          { ...show, extra: true },
          { ...show, root: "/other" },
          { ...show, id: "a/../b" },
          { ...show, time: 0 },
          { ...show, id: "demo", time: -1 },
          { ...presence, root: "/other" },
          { ...presence, clientInfo: { ...presence.clientInfo, extra: true } },
          { ...presence, agent: "x".repeat(129) },
        ].map((value) => JSON.stringify(value)),
      ]) {
        expect(JSON.parse(yield* raw(socket, line))).toMatchObject({ v: 1, ok: false });
      }

      expect(yield* Queue.size(changes)).toBe(0);
      expect(shown).toEqual([]);
      const valid = JSON.stringify({ ...show, id: "한글" });
      const full = valid + " ".repeat(65536 - Buffer.byteLength(valid));
      expect(yield* raw(socket, `${full} `)).toBe("");
      expect(JSON.parse(yield* raw(socket, full))).toEqual({ v: 1, ok: true, state });
      const input = { root, id: "demo/clip", time: 0 };
      expect(yield* showControl(input).pipe(local)).toEqual(state);
      expect(shown).toEqual([{ root, id: "한글" }, input]);
    }),
);

it.live(
  "private socket survives competing startup and refuses unsafe permissions or a substituted link",
  () =>
    Effect.gen(function* () {
      const { fs, socket, folder, listen, local } = yield* fixture;
      const read = readControl(false).pipe(local);
      const offline = yield* Effect.flip(read);
      expect(offline.message).toContain("bun run desktop:dev");
      expect(offline.unavailable).toBe(true);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* listen;
          expect((yield* fs.stat(folder)).mode & 0o777).toBe(0o700);
          expect((yield* fs.stat(socket)).mode & 0o777).toBe(0o600);
          expect((yield* Effect.flip(listen)).message).toContain("in use");
          expect(yield* read).toEqual(state);
          yield* fs.chmod(socket, 0o666);
          const unsafe = yield* Effect.flip(read);
          expect(unsafe.message).toContain("permissions");
          expect(unsafe.unavailable).toBeUndefined();
          yield* fs.chmod(socket, 0o600);
        }),
      );
      expect(yield* fs.exists(socket)).toBe(false);
      yield* fs.symlink(folder, socket);
      expect((yield* Effect.flip(listen)).message).toContain("Unsafe");
      expect(yield* fs.readLink(socket)).toBe(folder);
    }),
);

it.live("close preserves a replacement and the next startup recovers a dead socket", () =>
  Effect.gen(function* () {
    const { fs, dir, socket, listen, local } = yield* fixture;
    const dead = `${dir}/dead`;
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* listen;
        yield* fs.rename(socket, dead);
        yield* fs.writeFileString(socket, "replacement");
      }),
    );
    expect(yield* fs.readFileString(socket)).toBe("replacement");
    yield* fs.rename(dead, socket);
    yield* listen;
    expect(yield* readControl(false).pipe(local)).toEqual(state);
  }),
);

it.live(
  "presence updates replace one connection and scope close removes only that connection",
  () =>
    Effect.gen(function* () {
      const { listen, changes, local } = yield* fixture;
      yield* listen;
      const next = Queue.take(changes).pipe(Effect.timeout("2 seconds"));

      const idle = {
        root,
        agent: "Agent",
        clientInfo: { name: "Client", version: "1" },
        working: false,
      };

      const busy = { ...idle, working: true };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const update = yield* makePresence.pipe(local);
          yield* update(idle);
          expect(yield* next).toEqual([idle]);
          yield* update(busy);
          expect(yield* next).toEqual([busy]);
          yield* Effect.scoped(
            Effect.gen(function* () {
              const other = yield* makePresence.pipe(local);
              yield* other(idle);
              expect(yield* next).toEqual([busy, idle]);
            }),
          );
          expect(yield* next).toEqual([busy]);
        }),
      );
      expect(yield* next).toEqual([]);
    }),
);
