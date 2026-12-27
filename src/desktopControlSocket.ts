// FileSystem.stat follows symlinks and rounds inode numbers.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import { lstatSync, mkdirSync } from "node:fs";
import { Socket } from "node:net";

import { Cause, Deferred, Effect, MutableRef, Option, Queue, Schema } from "effect";

import { ControlError } from "./desktopControlProtocol.ts";

export const problem = (message: string) => new ControlError({ message });

export const absent = new ControlError({
  message: "Cutfac Desktop is unavailable.",
  unavailable: true,
});

const disconnected = problem("Cutfac Desktop disconnected.");

export const deadline = Effect.timeoutOrElse({
  duration: "3 seconds",
  orElse: () => Effect.fail(problem("Cutfac Desktop did not respond in time.")),
});

export const inspect = (file: string) =>
  Effect.try({
    try: () => Option.fromNullishOr(lstatSync(file, { bigint: true, throwIfNoEntry: false })),
    catch: () => problem(`Cannot inspect ${file}.`),
  });

const user = () => BigInt(process.geteuid?.() ?? -1);

const unsafe = (file: string) => problem(`Unsafe owner, type or permissions for ${file}.`);

export const address = Effect.fn("control.address")(function* (dir: string, create: boolean) {
  if (
    !dir.startsWith("/") ||
    dir.includes("\0") ||
    dir
      .split("/")
      .slice(1)
      .some((s) => s === "" || s === "." || s === "..")
  )
    return yield* problem("Invalid Cutfac user data path.");

  const folder = `${dir}/control`;
  const socket = `${folder}/mcp.sock`;

  if (Buffer.byteLength(socket) >= 104)
    return yield* problem(`Cutfac control socket path must be shorter than 104 bytes: ${socket}`);

  const parent = yield* inspect(dir);

  if (Option.isNone(parent)) return yield* absent;

  if (
    !parent.value.isDirectory() ||
    parent.value.uid !== user() ||
    (parent.value.mode & 0o022n) !== 0n
  )
    return yield* unsafe(dir);

  if (create)
    yield* Effect.try({
      try: () => mkdirSync(folder, { mode: 0o700 }),
      catch: (error) =>
        Schema.is(Schema.Struct({ code: Schema.Literal("EEXIST") }))(error)
          ? Option.none()
          : Option.some(problem(`Cannot create ${folder}.`)),
    }).pipe(
      Effect.catch((error) =>
        Option.match(error, { onNone: () => Effect.void, onSome: Effect.fail }),
      ),
    );

  const found = yield* inspect(folder);

  if (Option.isNone(found)) return yield* absent;
  const info = found.value;

  if (!info.isDirectory() || info.uid !== user() || (info.mode & 0o7777n) !== 0o700n)
    return yield* unsafe(folder);

  return { folder, socket, directoryId: `${info.dev}:${info.ino}` };
});

export const socketId = Effect.fn("control.socketId")(function* (file: string) {
  const found = yield* inspect(file);

  if (Option.isNone(found)) return Option.none<string>();
  const info = found.value;

  if (
    !info.isSocket() ||
    info.uid !== user() ||
    info.nlink !== 1n ||
    (info.mode & 0o7777n) !== 0o600n
  )
    return yield* unsafe(file);

  return Option.some(`${info.dev}:${info.ino}`);
});

const limit = 64 * 1024;

export const channel = Effect.fn("control.channel")(function* (socket: Socket) {
  const frames = yield* Queue.bounded<Buffer, ControlError>(8);
  const closed = yield* Deferred.make<void>();
  const buffer = Buffer.alloc(limit);
  const used = MutableRef.make(0);

  const close = () => {
    Queue.failCauseUnsafe(frames, Cause.fail(disconnected));
    Deferred.doneUnsafe(closed, Effect.void);
  };

  socket.on("error", close).once("close", close).once("end", close);
  socket.on("data", (bytes: Buffer) => {
    let offset = 0;

    while (offset < bytes.length) {
      const end = bytes.indexOf(10, offset);
      const to = end < 0 ? bytes.length : end;
      const size = MutableRef.get(used) + to - offset;

      if (size > limit) return socket.destroy();
      bytes.copy(buffer, MutableRef.get(used), offset, to);
      MutableRef.set(used, end < 0 ? size : 0);

      if (end < 0) break;

      if (!Queue.offerUnsafe(frames, Buffer.from(buffer.subarray(0, size))))
        return socket.destroy();
      offset = end + 1;
    }
  });

  const next = Queue.take(frames).pipe(
    Effect.flatMap((bytes) =>
      Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        catch: () => problem("Invalid UTF-8 in control frame."),
      }),
    ),
  );

  const send = (line: string) =>
    Effect.callback<void, ControlError>((resume) => {
      if (Buffer.byteLength(line) > limit)
        return resume(Effect.fail(problem("Control frame exceeds 64 KiB.")));

      if (socket.destroyed) return resume(Effect.fail(disconnected));
      socket.write(`${line}\n`, (error) =>
        resume(error != null ? Effect.fail(disconnected) : Effect.void),
      );
    });

  return { next, send, closed: Deferred.await(closed) };
});

export type Channel = Effect.Success<ReturnType<typeof channel>>;

// Bun on Darwin reports ENOENT even when a dead socket's inode still exists.
const refused = Schema.is(Schema.Struct({ code: Schema.Literals(["ECONNREFUSED", "ENOENT"]) }));

export const dial = Effect.fn("control.dial")(function* (path: string) {
  const socket = yield* Effect.acquireRelease(
    Effect.sync(() => new Socket()),
    (s) => Effect.sync(() => s.destroy()),
  );

  const connection = yield* channel(socket);

  const live = yield* Effect.callback<boolean, ControlError>((resume) => {
    socket.once("error", (error) =>
      resume(
        refused(error) ? Effect.succeed(false) : Effect.fail(problem(`Cannot connect to ${path}.`)),
      ),
    );
    socket.connect(path, () => resume(Effect.succeed(true)));
  }).pipe(deadline);

  return live ? Option.some(connection) : Option.none<Channel>();
});
