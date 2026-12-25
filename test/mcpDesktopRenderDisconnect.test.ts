import { expect, test } from "bun:test";

import {
  type Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  Layer,
  Path,
  Queue,
  Ref,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { COMPOSITION_COMMAND, defineVideo } from "../src/core/composition.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { newUuid } from "../src/core/crypto.ts";
import { createItem } from "../src/core/items.ts";
import { type RenderState, writeRender } from "../src/core/renderState.ts";
import { Workspace } from "../src/core/workspace.ts";
import { serveDesktopRenders } from "../src/desktopRender.ts";
import { testEffect } from "./effect.ts";
import { fakeAgents, FakeAgentDir, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("mcp disconnect"), fakeAgents));

const live: typeof it.live =
  process.platform === "darwin" ? it.live : (name) => test.skip(name, () => {});

const film = defineVideo({
  version: 1,
  output: "Film.mp4",
  width: 160,
  height: 90,
  fps: { num: 30, den: 1 },
  scenes: [{ id: "shot", frames: 4, background: "#111111", grade: { exposure: 1 }, layers: [] }],
});

const Message = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optional(Schema.Finite),
    result: Schema.optional(Schema.Json),
    method: Schema.optional(Schema.String),
    params: Schema.optional(Schema.Json),
  }),
);

const response = Schema.decodeEffect(Message);

// Unlike the normal MCP client, this peer can end stdin in the middle of a tools/call.
const connect = Effect.fnUntraced(function* () {
  const ws = yield* Workspace;
  const path = yield* Path.Path;
  const agents = yield* FakeAgentDir;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const input = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const cli = path.join(import.meta.dir, "../src/cli.ts");

  const child = yield* spawner.spawn(
    ChildProcess.make(process.execPath, ["--no-env-file", cli, "mcp", "--workspace", ws.root], {
      cwd: ws.root,
      env: { HOME: agents.dir, PATH: path.join(agents.dir, "bin") },
      stdin: Stream.fromQueue(input),
    }),
  );

  const messages = yield* Queue.unbounded<typeof Message.Type>();
  yield* child.stderr.pipe(Stream.runDrain, Effect.forkScoped);
  yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => line !== ""),
    Stream.mapEffect((line) => response(line)),
    Stream.filter(
      (message) => message.id !== undefined || message.method === "notifications/progress",
    ),
    Stream.runForEach((message) => Queue.offer(messages, message)),
    Effect.forkScoped,
  );

  const send = (method: string, params: Schema.JsonObject, id?: number) =>
    Queue.offer(
      input,
      new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`),
    );

  yield* send(
    "initialize",
    {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "disconnect-test", version: "1" },
    },
    1,
  );
  const receive = Queue.take(messages).pipe(Effect.timeout("10 seconds"));
  expect((yield* receive).result).toBeDefined();
  yield* send("notifications/initialized", {});

  return { send, receive, end: Queue.end(input), running: child.isRunning };
});

for (const signal of ["notifications/cancelled", "EOF"]) {
  live(
    `MCP ${signal} interrupts the open Desktop render before its 40-second poll expires`,
    () =>
      Effect.gen(function* () {
        const item = yield* createItem({ title: "Disconnect" });
        const composition = yield* saveFilm(item, film, undefined);
        const accepted = yield* Deferred.make<void>();
        const ended = yield* Deferred.make<boolean>();

        yield* serveDesktopRenders((_peer, request) =>
          request.kind === "probe"
            ? Effect.succeed({ kind: "ready" as const })
            : Effect.andThen(Deferred.succeed(accepted, undefined), Effect.never).pipe(
                Effect.onExit((exit) => Deferred.succeed(ended, Exit.hasInterrupts(exit))),
              ),
        );

        const peer = yield* connect();
        yield* peer.send(
          "tools/call",
          {
            name: "render",
            arguments: { id: item.id, composition, publish: true },
          },
          2,
        );
        yield* Deferred.await(accepted);

        if (signal === "EOF") yield* peer.end;
        else yield* peer.send(signal, { requestId: 2 });

        expect(yield* Deferred.await(ended).pipe(Effect.timeout("5 seconds"))).toBe(true);

        if (signal !== "EOF") expect(yield* peer.running).toBe(true);
      }),
    15_000,
  );
}

live(
  "a retry and id-only wait share one Desktop job and never substitute an earlier saved success",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Joined" });
      const revision = yield* saveFilm(item, film, undefined);
      const id = item.id;
      const calls = yield* Ref.make(0);
      const stop = yield* Deferred.make<void>();

      const state: RenderState = {
        item: id,
        command: COMPOSITION_COMMAND,
        cwd: "",
        jobId: yield* newUuid,
        output: film.output,
        revision,
        status: "running",
        owner: process.pid,
        startedAt: yield* Clock.currentTimeMillis,
        progress: { stage: "frames", unit: "frames", done: 2, total: 4, percent: 0.5 },
        log: [],
      };

      yield* writeRender({ ...state, status: "done", jobId: yield* newUuid });
      yield* serveDesktopRenders((_peer, request, progress) =>
        Effect.gen(function* () {
          if (request.kind === "probe") return { kind: "ready" } as const;
          yield* Ref.update(calls, (n) => n + 1);
          yield* progress(state);
          yield* Deferred.await(stop);

          return { kind: "result", state: { ...state, status: "stopped" } } as const;
        }),
      );

      const peer = yield* connect();
      const start = { id, composition: revision, publish: true };

      for (const [index, args] of [start, start, { id }].entries()) {
        const progressToken = index + 2;
        yield* peer.send(
          "tools/call",
          {
            name: "render",
            arguments: args,
            _meta: { progressToken },
          },
          progressToken,
        );

        expect(yield* peer.receive).toMatchObject({
          method: "notifications/progress",
          params: { progressToken, progress: 2, total: 4 },
        });
      }

      expect(yield* Ref.get(calls)).toBe(1);
      yield* Deferred.succeed(stop, undefined);

      const results = yield* Effect.all([peer.receive, peer.receive, peer.receive]);
      expect(results.map((reply) => reply.id).toSorted()).toEqual([2, 3, 4]);

      for (const reply of results)
        expect(reply.result).toMatchObject({
          structuredContent: { status: "stopped", revision },
        });

      yield* peer.send("tools/call", { name: "render", arguments: { id } }, 5);
      expect(yield* peer.receive).toMatchObject({ id: 5, result: { isError: true } });
    }),
  15_000,
);
