import { expect } from "bun:test";

import { Deferred, Effect, Queue, Ref, Schema, Stream } from "effect";
import { Sse } from "effect/encoding";
import { TestClock } from "effect/testing";

import { createItem } from "../src/core/items.ts";
import { RENDERS_DIR } from "../src/core/render.ts";
import { Workspace } from "../src/core/workspace.ts";
import { renderRoutes } from "../src/server/render.ts";
import { testEffect } from "./effect.ts";
import { boardServer, workspaceRoutes } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Render routes"));

const renderServer = Effect.gen(function* () {
  const server = yield* workspaceRoutes(renderRoutes);

  yield* createItem({ title: "Clip" });

  return server;
});

/** A render of `clip` this test process is running, as the MCP server would save it. */
const saveRunning = Effect.fnUntraced(function* (owner = process.pid) {
  const ws = yield* Workspace;

  yield* ws.writeText(
    `${RENDERS_DIR}/clip.json`,
    JSON.stringify({
      item: "clip",
      command: "npx remotion render",
      cwd: "",
      status: "running",
      progress: { stage: "frames", done: 12, total: 60, unit: "frames", percent: 0.2 },
      startedAt: 1,
      log: ["Rendered 12/60"],
      owner,
    }),
  );
});

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));

const events = (response: Response) =>
  Stream.fromReadableStream({
    evaluate: () => response.body ?? new ReadableStream(),
    onError: (error) => new Error(`The stream broke: ${String(error)}`),
  }).pipe(Stream.decodeText(), Stream.pipeThroughChannel(Sse.decode()));

const listen = Effect.fnUntraced(function* (response: Response, name: string) {
  const data = yield* Queue.unbounded<string>();
  yield* events(response).pipe(
    Stream.filter((event) => event.event === name),
    Stream.runForEach((event) => Queue.offer(data, event.data)),
    Effect.forkScoped,
  );

  return { next: Queue.take(data) };
});

it.effect("streams a new render after connection without waiting for a timer", () =>
  Effect.gen(function* () {
    const { send } = yield* renderServer;
    const response = yield* send("/api/item/render?id=clip");

    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const { next } = yield* listen(response, "render");
    expect(yield* decodeJson(yield* next)).toBeNull();
    yield* saveRunning();
    const render = yield* decodeJson(yield* next);

    expect(render).toMatchObject({ status: "running", progress: { done: 12, total: 60 } });
  }),
);

it.effect(
  "rechecks a running render without notification but stops polling after owner death",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const reads = yield* Ref.make(0);

      const { send } = yield* renderServer.pipe(
        Effect.provideService(Workspace, {
          ...ws,
          watchChanges: () => Stream.never,
          exists: (path) =>
            Effect.andThen(
              Ref.update(reads, (n) => n + 1),
              ws.exists(path),
            ),
        }),
      );

      yield* saveRunning();
      const { next } = yield* listen(yield* send("/api/item/render?id=clip"), "render");
      expect(yield* decodeJson(yield* next)).toMatchObject({ status: "running" });
      yield* saveRunning(2147483647);
      yield* TestClock.adjust("2 seconds");
      expect(yield* decodeJson(yield* next)).toMatchObject({ status: "stopped" });
      const stopped = yield* Ref.get(reads);

      yield* TestClock.adjust("5 seconds");
      yield* Effect.yieldNow;
      expect(yield* Ref.get(reads)).toBe(stopped);
    }),
);

it.effect("two galleries share one idle scan and both hear render starts and ends", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const scans = yield* Ref.make(0);
    const ready = yield* Deferred.make<void>();

    // macOS can deliver directory creation to a watcher started just after mkdir.
    yield* ws.mkdir(RENDERS_DIR);
    yield* TestClock.withLive(Effect.sleep("50 millis"));

    const { send } = yield* boardServer().pipe(
      Effect.provideService(Workspace, {
        ...ws,
        list: Effect.fnUntraced(function* (path: string) {
          if (path !== RENDERS_DIR) return yield* ws.list(path);
          yield* Ref.update(scans, (n) => n + 1);
          const files = yield* ws.list(path);
          yield* Deferred.succeed(ready, undefined);

          return files;
        }),
      }),
    );

    const { next: first } = yield* listen(yield* send("/api/events"), "change");
    const { next: second } = yield* listen(yield* send("/api/events"), "change");
    yield* Deferred.await(ready);
    yield* TestClock.withLive(Effect.sleep("50 millis"));
    yield* TestClock.adjust("5 seconds");
    yield* Effect.yieldNow;
    expect(yield* Ref.get(scans)).toBe(1);
    yield* saveRunning();
    expect(yield* first).toBe(RENDERS_DIR);
    expect(yield* second).toBe(RENDERS_DIR);
    yield* ws.remove(`${RENDERS_DIR}/clip.json`);
    expect(yield* first).toBe(RENDERS_DIR);
    expect(yield* second).toBe(RENDERS_DIR);
  }),
);

it.live("refuses an item that isn't there", () =>
  Effect.gen(function* () {
    const { send } = yield* renderServer;

    const response = yield* send("/api/item/render?id=missing");

    expect(response.status).toBe(404);
  }),
);

it.live("stopping leaves a note for the process running it", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { send } = yield* renderServer;

    yield* saveRunning();

    const response = yield* send("/api/item/render/stop?id=clip", { method: "POST" });

    expect(response.status).toBe(200);
    expect(yield* ws.exists(`${RENDERS_DIR}/clip.stop`)).toBe(true);
  }),
);
