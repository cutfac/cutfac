import {
  Cause,
  type Crypto,
  Deferred,
  Effect,
  Exit,
  FiberSet,
  type FileSystem,
  MutableRef,
  Option,
  type Path,
  Queue,
  Ref,
  Scope,
  Semaphore,
} from "effect";

import type { CommandFailed, CutfacError } from "./core/errors.ts";
import type { RenderState } from "./core/renderState.ts";
import type { Workspace } from "./core/workspace.ts";
import { peerPid } from "./desktopPeer.ts";
import {
  current,
  deadline,
  dial,
  type Endpoint,
  listen,
  oneDesktop,
} from "./desktopRenderEndpoint.ts";
import {
  type DesktopHandler,
  type DesktopReply,
  type DesktopRequest,
  failure,
  readRequest,
  readResponse,
  toError,
  unavailable,
  writeRequest,
  writeResponse,
} from "./desktopRenderProtocol.ts";
import type { FreeLimitReached } from "./plan.ts";

export { type DesktopHandler, DesktopReply, DesktopRequest } from "./desktopRenderProtocol.ts";

type Services = Workspace | Crypto.Crypto | Path.Path | FileSystem.FileSystem;

const MAX_REQUEST = 16 * 1024;

const MAX_RESPONSE = 256 * 1024;

const channel = (limit: number) => ({
  closed: Deferred.makeUnsafe<void>(),
  drain: MutableRef.make(Deferred.makeUnsafe<void, CommandFailed>()),
  lock: Semaphore.makeUnsafe(1),
  buffer: Buffer.alloc(limit),
  used: MutableRef.make(0),
});

type Channel = ReturnType<typeof channel>;

const drained = <Data extends Channel>(socket: Bun.Socket<Data>) => {
  Deferred.doneUnsafe(MutableRef.get(socket.data.drain), Effect.void);
};

const disconnected = <Data extends Channel>(socket: Bun.Socket<Data>) => {
  Deferred.doneUnsafe(socket.data.closed, Effect.void);
  Deferred.doneUnsafe(MutableRef.get(socket.data.drain), Effect.fail(unavailable()));
};

const send = Effect.fn("desktopRender.send")(
  function* <Data extends Channel>(socket: Bun.Socket<Data>, json: string, limit: number) {
    if (Buffer.byteLength(json) > limit) return yield* unavailable();

    const bytes = Buffer.from(`${json}\n`);
    let offset = 0;

    while (offset < bytes.length) {
      const wake = yield* Deferred.make<void, CommandFailed>();
      MutableRef.set(socket.data.drain, wake);

      const n = yield* Effect.try({
        try: () => socket.write(bytes.subarray(offset)),
        catch: unavailable,
      });

      if (n < 0) return yield* unavailable();
      offset += n;

      if (offset < bytes.length) yield* Deferred.await(wake);
    }
  },
  (effect, socket) => socket.data.lock.withPermit(effect).pipe(deadline),
);

// Delimit on bytes, not decoded chunks: a Unicode code point can straddle two reads.
function feed(data: Channel, bytes: Buffer, emit: (line: Buffer) => boolean) {
  let offset = 0;

  while (offset < bytes.length) {
    const end = bytes.indexOf(10, offset);
    const to = end < 0 ? bytes.length : end;
    const used = MutableRef.get(data.used);
    const size = used + to - offset;

    if (size > data.buffer.length) return false;

    bytes.copy(data.buffer, used, offset, to);
    MutableRef.set(data.used, end < 0 ? size : 0);

    if (end < 0) break;

    if (size === 0 || !emit(Buffer.from(data.buffer.subarray(0, size)))) return false;
    offset = end + 1;
  }

  return true;
}

const text = (bytes: Buffer) =>
  Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    catch: unavailable,
  });

interface Incoming extends Channel {
  readonly request: Deferred.Deferred<Buffer>;
}

const dispatch = Effect.fn("desktopRender.dispatch")(function* (
  endpoint: Endpoint,
  socket: Bun.Socket<Incoming>,
  peer: number,
  handler: DesktopHandler,
  serving: Ref.Ref<Option.Option<Endpoint>>,
) {
  const services = yield* Effect.context<Services>();
  const { closed } = socket.data;

  const connected = current(endpoint).pipe(
    Effect.provideContext(services),
    Effect.orElseSucceed(() => false),
    Effect.map(
      (valid) =>
        valid &&
        Option.isSome(Ref.getUnsafe(serving)) &&
        !Deferred.isDoneUnsafe(closed) &&
        Option.contains(peerPid(socket), peer),
    ),
  );

  const reply = (message: Parameters<typeof writeResponse>[0]) =>
    Effect.flatMap(writeResponse(message), (json) => send(socket, json, MAX_RESPONSE));

  const handshake = Effect.gen(function* () {
    const { root, instance } = endpoint;
    yield* reply({ kind: "hello", protocol: "cutfac-film/1", root, instance });

    const frame = yield* Deferred.await(socket.data.request).pipe(
      Effect.flatMap(text),
      Effect.flatMap(readRequest),
    );

    if (frame.root !== root || frame.instance !== instance || !(yield* connected))
      return yield* unavailable();

    yield* reply({ kind: "accepted" });

    return frame.request;
  });

  const request = yield* handshake.pipe(deadline);

  const progress = (state: RenderState) =>
    reply({ kind: "progress", state }).pipe(
      Effect.catch(() => Effect.andThen(Deferred.succeed(closed, undefined), Effect.interrupt)),
    );

  const terminal = yield* handler(peer, request, progress, connected).pipe(
    Effect.catch((e) => Effect.succeed(failure(e))),
  );

  yield* reply(terminal);
});

const incoming = (socket: Bun.Socket<Incoming>, bytes: Buffer) => {
  const { request } = socket.data;
  const end = bytes.indexOf(10);

  if (
    Deferred.isDoneUnsafe(request) ||
    (end >= 0 && end !== bytes.length - 1) ||
    !feed(socket.data, bytes, (line) => Deferred.doneUnsafe(request, Effect.succeed(line)))
  ) {
    disconnected(socket);
    socket.terminate();
  }
};

const install = Effect.fn("desktopRender.install")(function* (handler: DesktopHandler) {
  const serving = yield* Ref.make<Option.Option<Endpoint>>(Option.none());
  const run = yield* FiberSet.makeRuntime<Services>();
  const clients = MutableRef.make(0);

  const endpoint = yield* listen<Incoming>({
    open(socket) {
      socket.data = { ...channel(MAX_REQUEST), request: Deferred.makeUnsafe() };
      const peer = peerPid(socket);
      const owner = Ref.getUnsafe(serving);

      if (Option.isNone(peer) || Option.isNone(owner) || MutableRef.get(clients) >= 32) {
        socket.terminate();

        return;
      }

      MutableRef.increment(clients);
      run(
        dispatch(owner.value, socket, peer.value, handler, serving).pipe(
          Effect.raceFirst(Deferred.await(socket.data.closed)),
          Effect.ensuring(
            Effect.sync(() => {
              MutableRef.decrement(clients);
              socket.end();
            }),
          ),
          Effect.ignoreCause,
        ),
      );
    },
    data: incoming,
    drain: drained,
    close: disconnected,
    end: disconnected,
    error: disconnected,
  });

  yield* Effect.addFinalizer(() => Ref.set(serving, Option.none()));
  yield* Ref.set(serving, Option.some(endpoint));
});

export const serveDesktopRenders = Effect.fn("serveDesktopRenders")(function* (
  handler: DesktopHandler,
): Effect.fn.Return<void, never, Services | Scope.Scope> {
  const scope = yield* Scope.fork(yield* Effect.scope);
  yield* install(handler).pipe(
    Scope.provide(scope),
    Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
    Effect.catch(() => Effect.logWarning("Desktop film rendering is unavailable.")),
  );
});

const connect = Effect.fn("desktopRender.connect")(function* (request: DesktopRequest) {
  const endpoint = yield* oneDesktop();
  const frames = yield* Queue.bounded<Buffer, CommandFailed | Cause.Done>(64);

  const close = (socket: Bun.Socket<Channel>) => {
    disconnected(socket);
    Queue.failCauseUnsafe(frames, Cause.fail(unavailable()));
  };

  const result = yield* dial(endpoint, channel(MAX_RESPONSE), {
    data(socket, bytes) {
      if (!feed(socket.data, bytes, (line) => Queue.offerUnsafe(frames, line))) {
        close(socket);
        socket.terminate();
      } else if (Queue.sizeUnsafe(frames) >= 8) socket.pause();
    },
    drain: drained,
    close,
    end(socket) {
      if (MutableRef.get(socket.data.used) === 0) Queue.endUnsafe(frames);
      close(socket);
    },
    error: close,
  });

  if (Option.isNone(result)) return yield* unavailable();
  const socket = result.value;

  const next = Queue.take(frames).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        if (Queue.sizeUnsafe(frames) === 0 && socket.readyState === 1) socket.resume();
      }),
    ),
    Effect.flatMap(text),
    Effect.flatMap(readResponse),
    Effect.mapError(unavailable),
  );

  const hello = yield* next;

  if (
    hello.kind !== "hello" ||
    hello.root !== endpoint.root ||
    hello.instance !== endpoint.instance ||
    !(yield* current(endpoint)) ||
    !Option.contains(peerPid(socket), endpoint.pid)
  )
    return yield* unavailable();

  const { root, instance, protocol } = hello;
  const frame = yield* writeRequest({ protocol, root, instance, request });
  yield* send(socket, frame, MAX_REQUEST);

  if ((yield* next).kind !== "accepted") return yield* unavailable();

  const finish = Queue.take(frames).pipe(
    Effect.andThen(Effect.fail(unavailable())),
    Effect.catchIf(Cause.isDone, () => Effect.void),
    deadline,
  );

  return { next, finish };
});

export const requestDesktopRender = Effect.fn("requestDesktopRender")(function* (
  request: DesktopRequest,
  progress: (state: RenderState) => Effect.Effect<void>,
): Effect.fn.Return<DesktopReply, CutfacError | FreeLimitReached, Services | Scope.Scope> {
  const { next, finish } = yield* connect(request).pipe(deadline, Effect.mapError(unavailable));

  while (true) {
    const frame = yield* request.kind === "probe" ? next.pipe(deadline) : next;

    if (frame.kind !== "progress") yield* finish;

    if (frame.kind === "error" || frame.kind === "stale") return yield* toError(frame);

    if (frame.kind === "ready" && request.kind === "probe") return frame;

    if (
      request.kind !== "render" ||
      (frame.kind !== "progress" && frame.kind !== "result") ||
      frame.state.item !== request.intent.id
    )
      return yield* unavailable();

    if (frame.kind === "result") return frame;
    yield* progress(frame.state);
  }
}, Effect.scoped);
