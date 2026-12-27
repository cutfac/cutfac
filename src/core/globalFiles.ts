import { Effect, FileSystem, Option, Path, Schema } from "effect";

import { claudeConfigDir, codexHome } from "./agentConfig.ts";
import { AppData } from "./appData.ts";
import { withCodexLock, withLockPath } from "./codexLock.ts";
import { newUuid } from "./crypto.ts";
import { envVar } from "./env.ts";
import { WorkspaceError } from "./errors.ts";
import type { AgentName } from "./schema.ts";

const LIMIT = 4 * 1024 * 1024;

const failed = (message: string) => new WorkspaceError({ message });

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

const info = Effect.fnUntraced(function* (file: string) {
  yield* guard(file);
  const fs = yield* FileSystem.FileSystem;

  return yield* fs.stat(file).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
    Effect.mapError(() => failed(`Check access to ${file}.`)),
  );
});

type GlobalKey = AgentName | "preferences" | "claude-settings";

export class GlobalFileError extends Schema.TaggedError<GlobalFileError>()("GlobalFileError", {
  message: Schema.String,
}) {}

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

      if (Option.isNone(yield* info(jsonc))) return json;

      if (Option.isSome(yield* info(json))) {
        return yield* failed(
          `Keep one OpenCode config in ${folder}: opencode.json or opencode.jsonc.`,
        );
      }

      return jsonc;
    }
  }
});

export const serializeCodex = <A, R>(create: boolean, edit: Effect.Effect<A, WorkspaceError, R>) =>
  Effect.gen(function* () {
    const file = yield* location("codex");
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    yield* guard(file);

    if (create) {
      yield* fs
        .makeDirectory(path.dirname(file), { recursive: true, mode: 0o700 })
        .pipe(Effect.mapError(() => failed(`Check write permissions for ${file}.`)));
    }

    return yield* withCodexLock(file, edit).pipe(
      Effect.catchTag("CodexConfigBusy", () =>
        Effect.fail(failed(`Could not lock ${file}. Try again.`)),
      ),
    );
  });

const snapshot = Effect.fnUntraced(function* (file: string) {
  const stat = yield* info(file);

  if (Option.isNone(stat)) return Option.none();
  const { type, size, mode, nlink, uid, ino } = stat.value;
  const invalid = failed(`Check ${file}: use a regular UTF-8 file up to 4 MiB owned by this user.`);

  if (
    type !== "File" ||
    Number(size) > LIMIT ||
    Option.exists(nlink, (n) => n !== 1) ||
    Option.exists(uid, (id) => process.getuid !== undefined && process.getuid() !== id)
  ) {
    return yield* invalid;
  }

  const fs = yield* FileSystem.FileSystem;

  const bytes = yield* fs.open(file, { noFollow: process.platform !== "win32" }).pipe(
    Effect.flatMap((handle) => handle.readAlloc(Number(size) + 1)),
    Effect.map(Option.getOrElse(() => new Uint8Array())),
    Effect.scoped,
    Effect.mapError(() => failed(`Check read permissions for ${file}.`)),
  );

  if (bytes.length !== Number(size)) return yield* invalid;

  const text = yield* Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: () => invalid,
  });

  return Option.some({ text, mode: mode & 0o777, ino: Option.getOrNull(ino) });
});

const openGlobalFile = Effect.fn("globalFile")(function* (key: GlobalKey) {
  const file = yield* location(key);
  const original = yield* snapshot(file);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = path.dirname(file);
  const text = Option.map(original, (previous) => previous.text);

  const save = Effect.fn("globalFile.save")(function* (next: string) {
    if (Option.contains(text, next)) return;

    if (Buffer.byteLength(next) > LIMIT) return yield* failed(`${file} would exceed 4 MiB.`);
    const changed = failed(`${file} changed. Try again.`);
    const denied = () => failed(`Check write permissions for ${file}.`);
    const temp = path.join(folder, `.${yield* newUuid}.tmp`);
    const mode = Option.match(original, { onNone: () => 0o600, onSome: (old) => old.mode });

    yield* guard(file);
    yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 }).pipe(Effect.mapError(denied));
    yield* guard(file);
    yield* Effect.acquireUseRelease(
      fs.open(temp, { flag: "wx", mode: 0o600 }).pipe(Effect.mapError(denied)),
      (handle) =>
        Effect.gen(function* () {
          yield* handle.writeAll(new TextEncoder().encode(next)).pipe(Effect.mapError(denied));
          yield* handle.sync.pipe(Effect.mapError(denied));
          yield* fs.chmod(temp, mode).pipe(Effect.mapError(denied));

          if ((yield* location(key)) !== file) return yield* changed;
          const current = yield* snapshot(file);

          const before = Option.getOrNull(original);
          const after = Option.getOrNull(current);

          if (
            before?.ino !== after?.ino ||
            before?.mode !== after?.mode ||
            before?.text !== after?.text
          ) {
            return yield* changed;
          }

          if (Option.isNone(original)) {
            yield* fs.link(temp, file).pipe(Effect.mapError(denied));
          } else {
            yield* fs.rename(temp, file).pipe(Effect.mapError(denied));
          }
        }),
      () => Effect.ignore(fs.remove(temp, { force: true })),
    ).pipe(Effect.scoped);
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
