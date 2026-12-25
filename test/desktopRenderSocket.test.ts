import { describe, expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { Context, Deferred, Effect, Exit, Fiber, FileSystem, Layer, Ref, Scope } from "effect";

import { CommandFailed, Conflict } from "../src/core/errors.ts";
import type { RenderState } from "../src/core/renderState.ts";
import { Workspace } from "../src/core/workspace.ts";
import { initWorkspace } from "../src/core/workspaceRoot.ts";
import {
  type DesktopHandler,
  type DesktopRequest,
  requestDesktopRender,
  serveDesktopRenders,
} from "../src/desktopRender.ts";
import { oneDesktop } from "../src/desktopRenderEndpoint.ts";
import { FreeLimitReached } from "../src/plan.ts";
import { testEffect } from "./effect.ts";

const fixture = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-render-socket-" });
    const root = `${dir}/studio`;
    yield* initWorkspace(root, { name: "Fixture" });

    return Workspace.layer(root);
  }),
);

const it = testEffect(Layer.provideMerge(fixture, BunServices.layer));

const probe = requestDesktopRender({ kind: "probe", id: "demo" }, () => Effect.void);

const ready: DesktopHandler = () => Effect.succeed({ kind: "ready" });

const render: DesktopRequest = {
  kind: "render",
  intent: { id: "demo", revision: "first", publish: true },
};

const raw = Effect.fn("test.sendRenderFrame")(function* (unix: string, frame: string) {
  const closed = yield* Deferred.make<number>();
  const bytes = Buffer.from(frame);

  const write = (s: Bun.Socket<number>) => {
    if (s.data < bytes.length) s.data += s.write(bytes.subarray(s.data));
  };

  yield* Effect.acquireRelease(
    Effect.tryPromise(() =>
      Bun.connect<number>({
        unix,
        data: 0,
        socket: {
          open: write,
          drain: write,
          data() {},
          close(s) {
            Deferred.doneUnsafe(closed, Effect.succeed(s.data));
          },
        },
      }),
    ),
    (s) => Effect.sync(() => s.terminate()),
  );

  expect(yield* Deferred.await(closed)).toBe(bytes.length);
}, Effect.scoped);

describe.if(process.platform === "darwin")("private desktop film socket", () => {
  it.live(
    "canonical aliases stream Unicode progress in order and return the exact terminal state",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const fs = yield* FileSystem.FileSystem;
        const link = `${ws.root}/../alias`;
        yield* fs.symlink(ws.root, link);

        const alias = Context.get(yield* Layer.build(Workspace.layer(link)), Workspace);

        const frames = yield* Ref.make<RenderState[]>([]);

        const state: RenderState = {
          item: "demo",
          command: "film",
          cwd: "",
          owner: process.pid,
          status: "running",
          log: [],
          progress: { stage: "frames", done: 2, total: 9 },
          startedAt: 10,
        };

        const large = "프레임".repeat(20_000);
        const done: RenderState = { ...state, status: "done", endedAt: 21, output: "film.mp4" };
        const accepted = yield* Deferred.make<number>();

        yield* serveDesktopRenders((peer, _request, progress) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(accepted, peer);
            yield* progress({ ...state, log: [large] });
            yield* progress({ ...state, progress: { stage: "encoding" } });

            return { kind: "result", state: done } as const;
          }),
        );

        const reply = yield* requestDesktopRender(render, (s) =>
          Ref.update(frames, (all) => [...all, s]),
        ).pipe(Effect.provideService(Workspace, alias));

        const seen = yield* Ref.get(frames);

        expect(yield* Deferred.await(accepted)).toBe(process.pid);
        expect(seen.map((s) => s.progress.stage)).toEqual(["frames", "encoding"]);
        expect(seen[0]?.log[0] === large).toBe(true);
        expect(reply).toEqual({ kind: "result", state: done });
      }),
  );

  it.live(
    "the listener refuses extra authority, oversized frames and a different root before dispatch",
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make(0);
        yield* serveDesktopRenders(() =>
          Ref.update(calls, (n) => n + 1).pipe(Effect.as({ kind: "ready" } as const)),
        );
        const { unix, root, instance } = yield* oneDesktop();

        const envelope = (request: string, digest = root) =>
          `{"protocol":"cutfac-film/1","root":"${digest}","instance":"${instance}","request":${request}}\n`;

        const valid = '{"kind":"probe","id":"demo"}';

        yield* raw(unix, envelope(valid));
        expect(yield* Ref.get(calls)).toBe(1);

        for (const message of [
          envelope('{"kind":"probe","id":"demo","pid":1}'),
          envelope('{"kind":"render","intent":{"id":"demo","revision":"first","command":"x"}}'),
          envelope(
            '{"kind":"probe","id":"demo","owner":{"item":"demo","request":"a","run":"b","peer":1}}',
          ),
          envelope(
            `{"kind":"render","intent":{"id":"demo","revision":"first","label":"${"x".repeat(16_384)}"}}`,
          ),
          envelope(valid, "0".repeat(64)),
        ])
          yield* raw(unix, message);

        expect(yield* Ref.get(calls)).toBe(1);
      }),
  );

  it.live("a second live owner fails closed; a retired endpoint with a reused pid is ignored", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const first = yield* Scope.fork(yield* Effect.scope);
      yield* Scope.provide(serveDesktopRenders(ready), first);
      const original = yield* oneDesktop();
      const retired = `${original.dir}/${process.pid}.${"0".repeat(24)}`;
      const info = yield* fs.stat(original.dir);

      expect(info.mode & 0o777).toBe(0o700);
      expect(Buffer.byteLength(original.unix)).toBeLessThan(104);
      yield* serveDesktopRenders(ready);
      expect(yield* Effect.flip(probe)).toBeInstanceOf(CommandFailed);
      yield* fs.rename(original.unix, retired);
      yield* fs.writeFileString(original.unix, "replacement");
      yield* Scope.close(first, Exit.void);
      expect(yield* fs.readFileString(original.unix)).toBe("replacement");
      yield* fs.remove(original.unix);
      expect(yield* probe).toEqual({ kind: "ready" });
      yield* fs.remove(retired);
    }),
  );

  it.live(
    "a matching greeting cannot get the request when the kernel reports a different pid",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const received = yield* Deferred.make<boolean>();
        yield* serveDesktopRenders(ready);
        const { dir, unix, root, instance } = yield* oneDesktop();
        yield* fs.remove(unix);
        yield* Effect.acquireRelease(
          Effect.try(() =>
            Bun.listen({
              unix: `${dir}/${process.ppid}.${instance}`,
              socket: {
                open(socket) {
                  socket.write(
                    `{"kind":"hello","protocol":"cutfac-film/1","root":"${root}","instance":"${instance}"}\n`,
                  );
                },
                data(socket) {
                  Deferred.doneUnsafe(received, Effect.succeed(true));
                  socket.end();
                },
                close() {
                  Deferred.doneUnsafe(received, Effect.succeed(false));
                },
              },
            }),
          ),
          (listener) => Effect.sync(() => listener.stop(true)),
        );
        expect(yield* Effect.flip(probe)).toBeInstanceOf(CommandFailed);
        expect(yield* Deferred.await(received)).toBe(false);
      }),
  );

  it.live(
    "replacing the workspace at the same path revokes a live render’s publication check",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const ws = yield* Workspace;
        const check = yield* Deferred.make<Effect.Effect<boolean>>();
        yield* serveDesktopRenders((_peer, _request, _progress, connected) =>
          Effect.andThen(Deferred.succeed(check, connected), Effect.never),
        );
        const client = yield* Effect.forkScoped(requestDesktopRender(render, () => Effect.void));
        const connected = yield* Deferred.await(check);

        expect(yield* connected).toBe(true);
        yield* fs.rename(ws.root, `${ws.root}-retired`);
        yield* fs.makeDirectory(ws.root);
        expect(yield* connected).toBe(false);
        expect(yield* Effect.flip(probe)).toBeInstanceOf(CommandFailed);
        yield* Fiber.interrupt(client);
      }),
  );

  it.live(
    "interrupting a waiting client interrupts its render and revokes the publication check",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const interrupted = yield* Deferred.make<boolean>();
        yield* serveDesktopRenders((_peer, _request, _progress, connected) =>
          Effect.andThen(Deferred.succeed(started, undefined), Effect.never).pipe(
            Effect.onInterrupt(() =>
              Effect.flatMap(connected, (live) => Deferred.succeed(interrupted, live)),
            ),
          ),
        );
        const client = yield* Effect.forkScoped(requestDesktopRender(render, () => Effect.void));
        yield* Deferred.await(started);
        yield* Fiber.interrupt(client);
        expect(yield* Deferred.await(interrupted)).toBe(false);
      }),
  );

  it.live("server shutdown cannot be mistaken for a render result or a new endpoint", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.fork(yield* Effect.scope);
      const started = yield* Deferred.make<void>();
      yield* Scope.provide(
        serveDesktopRenders(() =>
          Effect.andThen(Deferred.succeed(started, undefined), Effect.never),
        ),
        scope,
      );
      const client = yield* Effect.forkScoped(requestDesktopRender(render, () => Effect.void));
      yield* Deferred.await(started);
      yield* Scope.close(scope, Exit.void);
      expect(yield* Effect.flip(Fiber.join(client))).toBeInstanceOf(CommandFailed);
      expect((yield* Effect.flip(probe)).message).toContain(
        "Open this workspace in Cutfac Desktop",
      );
    }),
  );

  it.live("remote errors keep their types without forwarding arbitrary error text", () =>
    Effect.gen(function* () {
      const message = "fixture process output";
      yield* serveDesktopRenders((_peer, request) =>
        Effect.fail(
          request.kind === "probe" ? new Conflict({ message }) : new FreeLimitReached({ message }),
        ),
      );
      const a = yield* Effect.flip(probe);
      const b = yield* Effect.flip(requestDesktopRender(render, () => Effect.void));

      expect(a).toBeInstanceOf(Conflict);
      expect(b).toBeInstanceOf(FreeLimitReached);
      expect(a.message + b.message).not.toContain(message);
    }),
  );
});

describe.if(process.platform !== "darwin")("desktop film socket without Darwin peer checks", () => {
  it.live("the server stays available to its caller but no render is dispatched", () =>
    Effect.gen(function* () {
      yield* serveDesktopRenders(ready);
      expect(yield* Effect.flip(probe)).toBeInstanceOf(CommandFailed);
    }),
  );
});
