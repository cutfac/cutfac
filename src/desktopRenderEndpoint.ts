// Effect FileSystem.stat follows links, rounds inode numbers and has no empty-only rmdir.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import { type BigIntStats, lstatSync, rmdirSync, unlinkSync } from "node:fs";

import { Effect, FileSystem, Option, Path, Schema } from "effect";

import { newUuid, sha256 } from "./core/crypto.ts";
import { processAlive } from "./core/runOwnership.ts";
import { Workspace } from "./core/workspace.ts";
import { peerPid } from "./desktopPeer.ts";
import { unavailable } from "./desktopRenderProtocol.ts";

// Darwin's sun_path is 104 bytes. Don't let TMPDIR, cwd or workspace files select a socket.
const TEMP = "/private/tmp";

const PREFIX = `${TEMP}/.cfr-`;

const stamp = (stat: BigIntStats) => `${stat.dev}:${stat.ino}`;

const inspect = (path: string) =>
  Effect.try({ try: () => lstatSync(path, { bigint: true }), catch: unavailable });

const address = Effect.fn("desktopRender.address")(function* () {
  const uid = process.geteuid?.();

  if (process.platform !== "darwin" || uid === undefined || uid !== process.getuid?.())
    return yield* unavailable();

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const ws = yield* Workspace;
  const canonical = yield* fs.realPath(ws.root);
  const base = canonical.toLowerCase().replace(/^\/system\/volumes\/data(?=\/|$)/, "") || "/";

  if (base === TEMP || TEMP.startsWith(`${base}/`) || base === "/" || base.startsWith(PREFIX))
    return yield* unavailable();

  const rootInfo = yield* inspect(canonical);
  const tmp = yield* inspect(TEMP);

  if (
    !rootInfo.isDirectory() ||
    !tmp.isDirectory() ||
    tmp.uid !== 0n ||
    (tmp.mode & 0o1000n) === 0n ||
    (yield* fs.realPath(TEMP)) !== TEMP
  )
    return yield* unavailable();

  const root = yield* sha256(`${canonical}\0${stamp(rootInfo)}`);
  const dir = path.join(TEMP, `.cfr-${uid}-${root.slice(0, 32)}`);

  return { root, dir, uid: BigInt(uid) };
});

const directory = Effect.fn("desktopRender.directory")(function* (create: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const location = yield* address();
  const { dir, uid } = location;

  if (create)
    yield* fs
      .makeDirectory(dir, { mode: 0o700 })
      .pipe(Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.void));

  const info = yield* inspect(dir);

  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o7777n) !== 0o700n)
    return yield* unavailable();

  return { ...location, directoryId: stamp(info) };
});

type Directory = Effect.Success<ReturnType<typeof directory>>;

export interface Endpoint extends Directory {
  readonly instance: string;
  readonly pid: number;
  readonly unix: string;
  readonly socketId: string;
}

const socketId = Effect.fn("desktopRender.socketId")(function* (unix: string, uid: bigint) {
  const info = yield* inspect(unix);

  if (!info.isSocket() || info.uid !== uid || info.nlink !== 1n) return yield* unavailable();

  return stamp(info);
});

const removeOwned = (name: string, id: string, parent?: Directory) =>
  Effect.try(() => {
    if (parent !== undefined) {
      const folder = lstatSync(parent.dir, { bigint: true });

      if (!folder.isDirectory() || stamp(folder) !== parent.directoryId) return;
    }

    const info = lstatSync(name, { bigint: true });

    if (stamp(info) !== id) return;

    if (info.isDirectory()) rmdirSync(name);
    else if (info.isSocket()) unlinkSync(name);
  }).pipe(Effect.ignore);

export const listen = Effect.fn("desktopRender.listen")(function* <Data>(
  socket: Bun.SocketHandler<Data>,
) {
  const fs = yield* FileSystem.FileSystem;

  const location = yield* Effect.acquireRelease(directory(true), ({ dir, directoryId }) =>
    removeOwned(dir, directoryId),
  );

  const { dir, uid } = location;
  const instance = (yield* newUuid).replaceAll("-", "").slice(0, 24);
  const pid = process.pid;
  const unix = `${dir}/${pid}.${instance}`;

  if (Buffer.byteLength(unix) >= 104) return yield* unavailable();

  // Bun.stop unconditionally unlinks its bind path, even after replacement. Bind privately,
  // publish with an exclusive hard link and retire the staging name before accepting requests.
  const staging = yield* Effect.acquireRelease(
    fs
      .makeTempDirectory({ directory: dir, prefix: ".bind-" })
      .pipe(Effect.flatMap((path) => Effect.map(inspect(path), (info) => ({ path, info })))),
    ({ path, info }) => removeOwned(path, stamp(info), location),
  );

  const { info } = staging;

  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o7777n) !== 0o700n)
    return yield* unavailable();

  const bind = `${staging.path}/s`;
  yield* Effect.acquireRelease(
    Effect.try({ try: () => Bun.listen<Data>({ unix: bind, socket }), catch: unavailable }),
    (listener) => Effect.sync(() => listener.stop(true)),
  );
  const id = yield* socketId(bind, uid);
  yield* Effect.acquireRelease(fs.link(bind, unix), () => removeOwned(unix, id, location));
  yield* removeOwned(bind, id, location);

  if ((yield* socketId(unix, uid)) !== id) return yield* unavailable();

  return { ...location, pid, unix, instance, socketId: id };
});

const stale = Schema.is(Schema.Struct({ code: Schema.Literals(["ENOENT", "ECONNREFUSED"]) }));

export const deadline = Effect.timeoutOrElse({
  duration: "5 seconds",
  orElse: () => Effect.fail(unavailable()),
});

export const dial = Effect.fn("desktopRender.dial")(function* <Data>(
  endpoint: Endpoint,
  data: Data,
  socket: Bun.SocketHandler<Data>,
) {
  const result = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: (signal) =>
        Bun.connect<Data>({
          unix: endpoint.unix,
          data,
          socket: {
            ...socket,
            open(s) {
              if (signal.aborted) s.terminate();
            },
          },
        }),
      catch: (error) => (stale(error) ? Option.none() : Option.some(unavailable())),
    }).pipe(
      Effect.asSome,
      Effect.catch((error) =>
        Option.match(error, { onNone: () => Effect.succeedNone, onSome: Effect.fail }),
      ),
      deadline,
    ),
    (connection) =>
      Effect.sync(() => {
        if (Option.isSome(connection)) connection.value.terminate();
      }),
    { interruptible: true },
  );

  if (Option.isSome(result) && !Option.contains(peerPid(result.value), endpoint.pid))
    return yield* unavailable();

  return result;
});

const parseName = Schema.decodeOption(
  Schema.String.check(Schema.isPattern(/^[1-9]\d{0,9}\.[a-f0-9]{24}$/)),
);

const reachable = (endpoint: Endpoint) =>
  dial(endpoint, undefined, { data() {} }).pipe(Effect.map(Option.isSome), Effect.scoped);

export const oneDesktop = Effect.fn("desktopRender.oneDesktop")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const location = yield* directory(false);
  const names = yield* fs.readDirectory(location.dir);
  const live: Endpoint[] = [];

  for (const name of names) {
    if (Option.isNone(parseName(name))) continue;
    const pid = Number(name.slice(0, -25));

    if (pid > 0x7fffffff || !(yield* processAlive(pid))) continue;

    const unix = `${location.dir}/${name}`;
    const id = yield* socketId(unix, location.uid);
    live.push({ ...location, instance: name.slice(-24), pid, unix, socketId: id });
  }

  // A PID may have been reused since a crash. Don't count a refused socket or unlink it.
  const owners = live.length < 2 ? live : yield* Effect.filter(live, reachable);

  if (owners.length !== 1 || owners[0] === undefined) return yield* unavailable();

  return owners[0];
});

export const current = Effect.fn("desktopRender.current")(function* (endpoint: Endpoint) {
  const owner = yield* oneDesktop();

  return (
    endpoint.root === owner.root &&
    endpoint.unix === owner.unix &&
    endpoint.directoryId === owner.directoryId &&
    endpoint.socketId === owner.socketId
  );
});
