import { Context, Crypto, Effect, FileSystem, Option, Path, Predicate, Schema } from "effect";

import { claudeConfigDir, codexHome } from "./agentConfig.ts";
import { AppData } from "./appData.ts";
import { presence } from "./codexConfig.ts";
import { codexLockPath, withLockPath } from "./codexLock.ts";
import { newUuid } from "./crypto.ts";
import { envVar } from "./env.ts";
import { WorkspaceError } from "./errors.ts";
import type { AgentName } from "./schema.ts";

const LIMIT = 4 * 1024 * 1024;

const failed = (message: string) => new WorkspaceError({ message });

const invalid = (file: string, resolved: string) =>
  failed(
    `Check ${file}${resolved === file ? "" : ` (${resolved})`}: use a regular UTF-8 file up to 4 MiB owned by this user, with a single hard link.`,
  );

const changedError = (file: string, detail?: string) =>
  failed(`${file} changed. Try again.${detail === undefined ? "" : ` ${detail}`}`);

const directory = Effect.fnUntraced(function* (dir: Option.Option<string>, label: string) {
  const path = yield* Path.Path;

  if (
    Option.isNone(dir) ||
    !path.isAbsolute(dir.value) ||
    dir.value.split(path.sep).includes("..")
  ) {
    return yield* failed(`Set an absolute ${label} directory and try again.`);
  }

  return dir.value;
});

const home = Effect.flatMap(envVar("HOME"), (value) => directory(value, "HOME"));

export const connectionLockPath = Effect.gen(function* () {
  const path = yield* Path.Path;

  return path.join(yield* directory(yield* AppData, "app data"), "agent-connections.lock");
});

export const serializeConnections = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const lock = yield* connectionLockPath;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* guard(lock);
    yield* fs
      .makeDirectory(path.dirname(lock), { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(() => failed(`Check write permissions for ${lock}.`)));
    yield* guard(lock);

    return yield* withLockPath(lock, lock, effect).pipe(
      Effect.catchTag("CodexConfigBusy", () =>
        Effect.fail(failed("Could not lock agent settings. Try again.")),
      ),
    );
  });

const guard = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  for (let part = file; path.dirname(part) !== part; part = path.dirname(part)) {
    if (process.platform === "darwin" && (part === "/var" || part === "/tmp")) break;

    if (yield* Effect.isSuccess(fs.readLink(part))) {
      return yield* failed(`Use a regular file without symbolic links: ${file}`);
    }
  }
});

const guardFor = (file: string, target: string) =>
  guard(target).pipe(
    Effect.mapError(() =>
      failed(
        `Use a regular file without symbolic links: ${file}${target === file ? "" : ` (${target})`}`,
      ),
    ),
  );

const stale = (file: string) => (error: WorkspaceError) => changedError(file, error.message);

type GlobalKey = AgentName | "preferences" | "claude-settings";

export class GlobalFileError extends Schema.TaggedError<GlobalFileError>()("GlobalFileError", {
  message: Schema.String,
}) {}

const isRegular = (info: FileSystem.File.Info) =>
  info.type === "File" &&
  Number(info.size) <= LIMIT &&
  Option.contains(info.nlink, 1) &&
  Option.isSome(info.ino) &&
  (process.getuid === undefined || Option.contains(info.uid, process.getuid()));

const sameIdentity = (a: FileSystem.File.Info, b: FileSystem.File.Info) =>
  a.dev === b.dev && Option.isSome(a.ino) && Option.contains(b.ino, a.ino.value);

const sameInfo = (a: FileSystem.File.Info, b: FileSystem.File.Info) =>
  a.type === b.type &&
  sameIdentity(a, b) &&
  a.mode === b.mode &&
  Number(a.size) === Number(b.size) &&
  Option.getOrNull(a.nlink) === Option.getOrNull(b.nlink) &&
  Option.getOrNull(a.uid) === Option.getOrNull(b.uid);

const statOf = (file: string, target: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs
      .stat(target)
      .pipe(Effect.mapError(() => failed(`Check access to ${file} and its symbolic links.`))),
  );

type Resolved = {
  readonly resolved: string;
  readonly info: Option.Option<FileSystem.File.Info>;
};

const resolveAgentPath = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let probe = file;
  const tail: string[] = [];

  while (true) {
    const found = yield* fs.realPath(probe).pipe(
      Effect.asSome,
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
      Effect.mapError(() =>
        failed(`Check access to ${file} and make sure symbolic links resolve without loops.`),
      ),
    );

    if (Option.isSome(found)) {
      if (tail.length === 0) {
        const resolved = yield* statOf(file, found.value);

        if (found.value !== file) {
          const logical = yield* statOf(file, file);

          if (!sameIdentity(logical, resolved))
            return yield* failed(`Check ${file}: symbolic links resolve to a different file.`);
        }

        return { resolved: found.value, info: Option.some(resolved) } satisfies Resolved;
      }

      const ancestor = yield* statOf(file, found.value);

      if (probe !== found.value) {
        const logical = yield* statOf(file, probe);

        if (!sameIdentity(logical, ancestor))
          return yield* failed(`Check ${file}: symbolic links resolve to a different folder.`);
      }

      if (ancestor.type !== "Directory")
        return yield* failed(
          `Check ${file}: its parent is not a directory; fix its symbolic links.`,
        );

      return { resolved: path.join(found.value, ...tail), info: Option.none() } satisfies Resolved;
    }

    const parent = path.dirname(probe);

    if (parent === probe)
      return yield* failed(
        `Check ${file}: its path does not lead to an existing folder; fix its symbolic links.`,
      );

    const look = yield* presence(fs.readLink(probe));

    if (look === "here")
      return yield* failed(
        `Check ${file}: broken symbolic link at ${probe}; fix it and try again.`,
      );

    if (look === "unknown") return yield* failed(`Check access to ${file} and its symbolic links.`);

    tail.unshift(path.basename(probe));
    probe = parent;
  }
});

const resolveStrict = Effect.fnUntraced(function* (file: string) {
  yield* guard(file);
  const fs = yield* FileSystem.FileSystem;

  const info = yield* fs.stat(file).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
    Effect.mapError(() => failed(`Check access to ${file}.`)),
  );

  return { resolved: file, info } satisfies Resolved;
});

const resolveTarget = (key: GlobalKey, file: string) =>
  key === "preferences" ? resolveStrict(file) : resolveAgentPath(file);

const location = Effect.fnUntraced(function* (key: GlobalKey) {
  const path = yield* Path.Path;

  switch (key) {
    case "preferences":
      return path.join(yield* directory(yield* AppData, "app data"), "agent-connections.json");
    case "claude-settings":
      return path.join(
        yield* directory(yield* claudeConfigDir, "CLAUDE_CONFIG_DIR"),
        "settings.json",
      );
    case "claude": {
      const root = yield* home;
      const dir = Option.orElse(yield* envVar("CLAUDE_CONFIG_DIR"), () => Option.some(root));

      return path.join(yield* directory(dir, "CLAUDE_CONFIG_DIR"), ".claude.json");
    }

    case "codex":
      return path.join(yield* directory(yield* codexHome, "CODEX_HOME"), "config.toml");
    case "antigravity":
      return path.join(yield* home, ".gemini", "config", "mcp_config.json");
    case "opencode": {
      const root = yield* home;

      const base = Option.getOrElse(yield* envVar("XDG_CONFIG_HOME"), () =>
        path.join(root, ".config"),
      );

      const dir = Option.orElse(yield* envVar("OPENCODE_CONFIG_DIR"), () =>
        Option.some(path.join(base, "opencode")),
      );

      const folder = yield* directory(dir, "OpenCode config");
      const json = path.join(folder, "opencode.json");
      const jsonc = `${json}c`;

      if (Option.isNone((yield* resolveAgentPath(jsonc)).info)) return json;

      if (Option.isSome((yield* resolveAgentPath(json)).info)) {
        return yield* failed(
          `Keep one OpenCode config in ${folder}: opencode.json or opencode.jsonc.`,
        );
      }

      return jsonc;
    }
  }
});

type CodexPin = { readonly target: string; readonly lock: string };

const ExpectedCodex = Context.Reference<Option.Option<CodexPin>>("cutfac/globalFiles.codexTarget", {
  defaultValue: () => Option.none(),
});

export const serializeCodex = <A, R>(create: boolean, edit: Effect.Effect<A, WorkspaceError, R>) =>
  Effect.gen(function* () {
    const file = yield* location("codex");
    const target = (yield* resolveAgentPath(file)).resolved;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* guardFor(file, target);

    if (create) {
      yield* fs
        .makeDirectory(path.dirname(target), { recursive: true, mode: 0o700 })
        .pipe(Effect.mapError(() => failed(`Check write permissions for ${file}.`)));
      yield* guardFor(file, target);
    }

    const lock = yield* codexLockPath(target);
    const pin: CodexPin = { target, lock };

    const locked = Effect.gen(function* () {
      const current = yield* resolveAgentPath(file).pipe(Effect.mapError(stale(file)));

      if (current.resolved !== target)
        return yield* changedError(file, `Original target ${target}; now ${current.resolved}.`);

      if ((yield* codexLockPath(current.resolved)) !== lock)
        return yield* changedError(file, `The lock for ${target} changed.`);
      yield* guardFor(file, target);

      return yield* edit.pipe(Effect.provideService(ExpectedCodex, Option.some(pin)));
    });

    return yield* withLockPath(lock, file, locked).pipe(
      Effect.catchTag("CodexConfigBusy", () =>
        Effect.fail(failed(`Could not lock ${file}. Try again.`)),
      ),
    );
  });

type Snapshot = Readonly<{ text: string; info: FileSystem.File.Info }>;

const snapshot = Effect.fnUntraced(function* (
  file: string,
  target: string,
  resolvedInfo: Option.Option<FileSystem.File.Info>,
) {
  const fs = yield* FileSystem.FileSystem;

  if (Option.isNone(resolvedInfo)) return Option.none<Snapshot>();
  const stat = resolvedInfo.value;
  const bad = () => invalid(file, target);

  if (!isRegular(stat)) return yield* invalid(file, target);
  const ino = Option.getOrThrow(stat.ino);

  const bytes = yield* fs.open(target, { noFollow: process.platform !== "win32" }).pipe(
    Effect.mapError(bad),
    Effect.flatMap((handle) =>
      Effect.gen(function* () {
        const opened = yield* handle.stat.pipe(Effect.mapError(bad));

        if (
          !isRegular(opened) ||
          opened.dev !== stat.dev ||
          !Option.contains(opened.ino, ino) ||
          opened.mode !== stat.mode ||
          Number(opened.size) !== Number(stat.size)
        )
          return yield* invalid(file, target);

        return yield* handle.readAlloc(Number(stat.size) + 1).pipe(Effect.mapError(bad));
      }),
    ),
    Effect.scoped,
    Effect.map(Option.getOrElse(() => new Uint8Array())),
  );

  if (bytes.length !== Number(stat.size)) return yield* invalid(file, target);

  const text = yield* Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: () => bad(),
  });

  return Option.some({ text, info: stat });
});

const sameSnapshot = (before: Option.Option<Snapshot>, after: Option.Option<Snapshot>) => {
  const a = Option.getOrNull(before);
  const b = Option.getOrNull(after);

  return a === null || b === null ? a === b : a.text === b.text && sameInfo(a.info, b.info);
};

const samePresence = (
  snapshotSource: Option.Option<Snapshot>,
  info: Option.Option<FileSystem.File.Info>,
) => {
  const a = Option.getOrNull(snapshotSource);
  const b = Option.getOrNull(info);

  return a === null || b === null ? a === null && b === null : sameInfo(a.info, b);
};

const openGlobalFile = Effect.fn("globalFile")(function* (key: GlobalKey) {
  const file = yield* location(key);
  const expected = key === "codex" ? yield* ExpectedCodex : Option.none<CodexPin>();
  const pin = Option.getOrNull(expected);

  const resolved = yield* resolveTarget(key, file).pipe(
    Effect.mapError((error) => (pin === null ? error : changedError(file, error.message))),
  );

  if (pin !== null && pin.target !== resolved.resolved)
    return yield* changedError(file, `Expected target ${pin.target}; now ${resolved.resolved}.`);

  const target = resolved.resolved;
  yield* guardFor(file, target);
  const original = yield* snapshot(file, target, resolved.info);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = Option.map(original, (previous) => previous.text);

  const save = Effect.fn("globalFile.save")(function* (next: string) {
    if (Option.contains(text, next)) return;

    if (Buffer.byteLength(next) > LIMIT) return yield* failed(`${file} would exceed 4 MiB.`);
    const denied = () => failed(`Check write permissions for ${file}.`);

    const mode = Option.match(original, {
      onNone: () => 0o600,
      onSome: (old) => old.info.mode & 0o777,
    });

    const badRequest = stale(file);
    const resolveCurrent = () => resolveTarget(key, file).pipe(Effect.mapError(badRequest));

    const write = (
      temp: string,
      publish: Effect.Effect<
        void,
        WorkspaceError,
        Crypto.Crypto | FileSystem.FileSystem | Path.Path
      >,
    ) =>
      Effect.acquireUseRelease(
        fs.open(temp, { flag: "wx", mode: 0o600 }).pipe(Effect.mapError(denied)),
        (handle) =>
          Effect.gen(function* () {
            yield* handle.writeAll(new TextEncoder().encode(next)).pipe(Effect.mapError(denied));
            yield* handle.sync.pipe(Effect.mapError(denied));
            yield* fs.chmod(temp, mode).pipe(Effect.mapError(denied));
            yield* publish;
          }),
        () => Effect.ignore(fs.remove(temp, { force: true })),
      ).pipe(Effect.scoped);

    if ((yield* resolveCurrent()).resolved !== target)
      return yield* changedError(file, `Original target ${target} changed.`);
    yield* guardFor(file, target);
    yield* fs
      .makeDirectory(path.dirname(target), { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(denied));
    yield* guardFor(file, target);
    const temp = path.join(path.dirname(target), `.${yield* newUuid}.tmp`);

    yield* write(
      temp,
      Effect.gen(function* () {
        yield* guardFor(file, target);
        const current = yield* resolveCurrent();

        if (current.resolved !== target)
          return yield* changedError(file, `Original target ${target} changed.`);

        const now = yield* snapshot(file, target, current.info).pipe(Effect.mapError(badRequest));

        if (!sameSnapshot(original, now))
          return yield* changedError(file, `Original target ${target} changed.`);

        if (pin !== null && (yield* codexLockPath(target)) !== pin.lock)
          return yield* changedError(file, `The lock for ${target} changed.`);

        if ((yield* location(key).pipe(Effect.mapError(badRequest))) !== file)
          return yield* changedError(file, `Selected config changed.`);

        const latest = yield* resolveCurrent();

        if (latest.resolved !== target || !samePresence(now, latest.info))
          return yield* changedError(file, `Original target ${target} changed.`);
        yield* guardFor(file, target);

        if (Option.isSome(original)) {
          yield* fs.rename(temp, target).pipe(Effect.mapError(denied));
        } else {
          yield* fs
            .link(temp, target)
            .pipe(
              Effect.mapError((error) =>
                Predicate.isTagged(error.reason, "AlreadyExists")
                  ? changedError(file, `Target ${target} now exists.`)
                  : denied(),
              ),
            );
        }
      }),
    );
  });

  return { file, text, save };
});

const claudeSettings = openGlobalFile("claude-settings").pipe(
  Effect.mapError(({ message }) => new GlobalFileError({ message })),
);

export function globalFile(key: "claude-settings"): typeof claudeSettings;
export function globalFile(key: AgentName | "preferences"): ReturnType<typeof openGlobalFile>;
export function globalFile(
  key: GlobalKey,
): typeof claudeSettings | ReturnType<typeof openGlobalFile>;
export function globalFile(key: GlobalKey) {
  return key === "claude-settings" ? claudeSettings : openGlobalFile(key);
}
