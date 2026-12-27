import {
  Cache,
  DateTime,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Predicate,
  Stream,
} from "effect";

import { WorkspaceError } from "./errors.ts";
import { byteLength, MAX_FILE_NAME_BYTES } from "./fileName.ts";
import type { WorkspaceService } from "./workspace.ts";
import { fileFailure } from "./workspaceRoot.ts";

export const canMemoize = (stamp: string | undefined) => stamp?.startsWith("v1-") === true;

export const resolveWorkspacePath = Effect.fn("Workspace.resolveWorkspacePath")(function* (
  root: string,
  rel: string,
) {
  const path = yield* Path.Path;

  if (path.isAbsolute(rel))
    return yield* new WorkspaceError({ message: `Expected a workspace-relative path, got ${rel}` });

  const full = path.resolve(root, rel);

  if (full !== root && !full.startsWith(root + path.sep))
    return yield* new WorkspaceError({ message: `Path escapes the workspace: ${rel}` });

  if (rel.split(/[\\/]/).some((name) => byteLength(name) > MAX_FILE_NAME_BYTES))
    return yield* new WorkspaceError({
      message: `A name in ${rel} is longer than the ${MAX_FILE_NAME_BYTES} bytes a file name can have`,
    });

  return full;
});

const workspaceGuard = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = yield* fs.realPath(root).pipe(Effect.mapError(fileFailure("resolve", root)));

  const check = Effect.fnUntraced(function* (full: string, type: "File" | "Directory") {
    const file = path.relative(root, full).split(path.sep).join("/");
    const resolved = yield* fs.realPath(full).pipe(Effect.mapError(fileFailure("resolve", file)));
    const stat = yield* fs.stat(resolved).pipe(Effect.mapError(fileFailure("read", file)));

    if (resolved.normalize() !== path.resolve(base, file).normalize() || stat.type !== type) {
      return yield* new WorkspaceError({
        message: `Use a regular ${type.toLowerCase()} inside the workspace for ${file}`,
      });
    }

    return full;
  });

  return { base, check };
});

export const regularWorkspaceFile = Effect.fn("Workspace.regularWorkspaceFile")(function* (
  root: string,
  rel: string,
) {
  const { check } = yield* workspaceGuard(root);

  return yield* check(yield* resolveWorkspacePath(root, rel), "File");
});

export const workspaceFiles = Effect.fnUntraced(function* ({
  root,
  abs,
  rel,
}: Pick<WorkspaceService, "root" | "abs" | "rel">) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { base, check } = yield* workspaceGuard(root);

  const regularFile = Effect.fn("Workspace.regularFile")(function* (file: string) {
    return yield* check(yield* abs(file), "File");
  });

  const onDisk = Effect.fn("Workspace.onDisk")(function* (file: string) {
    const parts = rel(yield* abs(file)).split("/");

    for (const end of parts.keys()) {
      const linked = yield* fs.readLink(path.join(root, ...parts.slice(0, end + 1))).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );

      if (linked) return Option.none<string>();
    }

    const real = yield* fs.realPath(path.join(root, ...parts)).pipe(Effect.option);

    if (Option.isNone(real)) return Option.none<string>();
    const named = path.relative(base, real.value).split(path.sep);

    return named.length === parts.length && named[0] !== ".."
      ? Option.some(named.join("/"))
      : Option.none<string>();
  });

  const safeDirectory = Effect.fn("Workspace.safeDirectory")(function* (dir: string) {
    const full = yield* abs(dir);

    if (yield* fs.exists(full).pipe(Effect.mapError(fileFailure("check", dir)))) {
      yield* check(full, "Directory");

      return;
    }

    let parent = root;

    for (const part of rel(full).split("/")) {
      if (part === "") continue;
      parent = path.join(parent, part);
      yield* fs.makeDirectory(parent).pipe(
        Effect.catchIf(
          (error) => Predicate.isTagged(error.reason, "AlreadyExists"),
          () => Effect.void,
        ),
        Effect.mapError(fileFailure("create", dir)),
      );
      yield* check(parent, "Directory");
    }
  });

  const stampOf = Effect.fn("Workspace.stamp")(function* (file: string) {
    const full = yield* regularFile(file);

    const stat = yield* Effect.tryPromise({
      try: () => Bun.file(full).stat(),
      catch: () => new WorkspaceError({ message: `Could not inspect ${file}` }),
    });

    const reliable =
      process.platform !== "win32" &&
      stat.dev !== 0 &&
      stat.ino !== 0 &&
      !Number.isInteger(stat.ctimeMs);

    return [
      reliable ? "v1" : "volatile",
      stat.dev,
      stat.ino,
      stat.ctimeMs,
      stat.mtimeMs,
      stat.size,
    ].join("-");
  });

  const hashFile = Effect.fn("Workspace.hashFile")(function* ({
    file,
    stamp,
  }: {
    file: string;
    stamp: string;
  }) {
    const hash = new Bun.CryptoHasher("sha256");
    yield* fs.stream(yield* regularFile(file), { chunkSize: 1024 * 1024 }).pipe(
      Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))),
      Effect.mapError(fileFailure("hash", file)),
    );

    if ((yield* stampOf(file)) !== stamp)
      return yield* new WorkspaceError({ message: `${file} changed while it was being read` });

    return hash.digest("hex");
  });

  const digests = yield* Cache.makeWith(hashFile, {
    capacity: 4096,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : 0),
  });

  const identity = Effect.fn("Workspace.identity")(function* (file: string) {
    const stamp = yield* stampOf(file);

    return canMemoize(stamp) ? stamp : `sha256-${yield* hashFile({ file, stamp })}`;
  });

  const digest = Effect.fn("Workspace.digest")(function* (file: string) {
    const stamp = yield* stampOf(file);

    return canMemoize(stamp)
      ? yield* Cache.get(digests, { file, stamp })
      : yield* hashFile({ file, stamp });
  });

  const publish = Effect.fn("Workspace.publish")(function* (temp: string, dest: string) {
    const full = yield* abs(dest);
    yield* check(path.dirname(full), "Directory");
    yield* fs
      .rename(yield* regularFile(temp), full)
      .pipe(Effect.mapError(fileFailure("publish", dest)));
  });

  const touch = Effect.fn("Workspace.touch")(function* (file: string) {
    const full = yield* abs(file);
    const now = yield* DateTime.nowAsDate;

    yield* fs.utimes(full, now, now).pipe(Effect.mapError(fileFailure("touch", file)));
  });

  return { regularFile, onDisk, safeDirectory, stampOf, identity, digest, publish, touch };
});
