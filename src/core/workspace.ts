import {
  Context,
  Crypto,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import type { PlatformError } from "effect/PlatformError";
import { parse, stringify } from "yaml";

import { changeHub } from "./changeFeed.ts";
import { WorkspaceError } from "./errors.ts";
import { byteLength, MAX_FILE_NAME_BYTES } from "./fileName.ts";
import { replaceFile } from "./replaceFile.ts";
import { WorkspaceConfig } from "./schema.ts";
import { canMemoize, workspaceFiles } from "./workspaceFiles.ts";
import { CONFIG_FILE, fileFailure, findRootState, renameLegacyFiles } from "./workspaceRoot.ts";

export { slugify } from "./fileName.ts";

export const ANY_CHANGE = "";

type Outcome<A> = Effect.Effect<A, WorkspaceError>;

export type ImportSource = string | Stream.Stream<Uint8Array, PlatformError>;

export interface FileStat {
  readonly size: number;
  /** Milliseconds since the epoch. */
  readonly mtime: number;
}

export interface Entry extends FileStat {
  readonly name: string;
  readonly dir: boolean;
}

/** What a look at a path the user named finds: a folder and its visible names, or a file. */
export type Peek =
  | { readonly dir: true; readonly names: ReadonlyArray<string> }
  | { readonly dir: false };

/** All workspace reads and writes go through here, with relative paths confined to the root. */
export class Workspace extends Context.Service<
  Workspace,
  {
    readonly root: string;
    readonly config: WorkspaceConfig;
    /** Resolve a workspace-relative path, refusing anything that escapes the root. */
    readonly abs: (rel: string) => Effect.Effect<string, WorkspaceError>;
    /** The workspace-relative, `/`-separated form of an absolute path inside the root. */
    readonly rel: (abs: string) => string;
    readonly exists: (rel: string) => Effect.Effect<boolean, WorkspaceError>;
    readonly readText: (rel: string) => Effect.Effect<string, WorkspaceError>;
    readonly writeText: (rel: string, text: string) => Effect.Effect<void, WorkspaceError>;
    /** Replace existing file privately; fails without owner rw. Use claimFile for new files. */
    readonly replacePrivateText: (rel: string, text: string) => Outcome<void>;
    readonly writeBytes: (rel: string, bytes: Uint8Array) => Effect.Effect<void, WorkspaceError>;
    readonly readYaml: <A, I>(rel: string, schema: Schema.Codec<A, I>) => Outcome<A>;
    readonly writeYaml: <A, I>(rel: string, schema: Schema.Codec<A, I>, value: A) => Outcome<void>;
    readonly mkdir: (rel: string) => Effect.Effect<void, WorkspaceError>;
    /** Take a new file or folder name once; false if taken, even across processes. */
    readonly claimFolder: (rel: string) => Effect.Effect<boolean, WorkspaceError>;
    readonly claimFile: (rel: string, contents?: string, access?: "private") => Outcome<boolean>;
    readonly copy: (fromRel: string, toRel: string) => Effect.Effect<void, WorkspaceError>;
    /** Copy a folder and everything in it, keeping files already at the destination. */
    readonly copyTree: (fromRel: string, toRel: string) => Effect.Effect<void, WorkspaceError>;
    /** Copy a file from outside the workspace (an upload, a download, a CLI argument) into it. */
    readonly importFile: (source: ImportSource, toRel: string) => Outcome<void>;
    readonly stat: (rel: string) => Effect.Effect<FileStat, WorkspaceError>;
    readonly touch: (rel: string) => Effect.Effect<void, WorkspaceError>;
    /** Direct children, without dotfiles, sorted by name. Empty when the folder is missing. */
    readonly list: (rel: string) => Effect.Effect<ReadonlyArray<Entry>, WorkspaceError>;
    readonly remove: (rel: string) => Effect.Effect<void, WorkspaceError>;
    /** Inspect any absolute path without changing it; sorted visible folder names, or a file. */
    readonly peek: (full: string) => Effect.Effect<Peek, WorkspaceError>;
    /** Up to `maxBytes` from the start of a file the user named, inside the workspace or not. */
    readonly peekText: (full: string, maxBytes: number) => Effect.Effect<string, WorkspaceError>;
    /** Up to `maxBytes` of a file the user named, as bytes, such as an image. */
    readonly peekBytes: (full: string, maxBytes: number) => Outcome<Uint8Array>;
    /** Serialize effects sharing a key, such as one file's read-modify-write; not reentrant. */
    readonly exclusive: <A, E, R>(
      key: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    /** Changed paths (no dot dirs, dist, node_modules); lag sends ANY_CHANGE; ends if unwatchable. */
    readonly changes: Stream.Stream<string>;
    readonly watchChanges: (matches: (path: string) => boolean) => Stream.Stream<string>;
    readonly fileChanges: (file: string) => Stream.Stream<void>;
    readonly safeDirectory: (dir: string) => Effect.Effect<void, WorkspaceError>;
    readonly regularFile: (rel: string) => Effect.Effect<string, WorkspaceError>;
    /** `rel` spelled as on disk (macOS opens any case or Unicode form); none if missing or linked. */
    readonly onDisk: (rel: string) => Effect.Effect<Option.Option<string>, WorkspaceError>;
    readonly identity: (rel: string) => Effect.Effect<string, WorkspaceError>;
    readonly fastIdentity: (rel: string) => Effect.Effect<Option.Option<string>, WorkspaceError>;
    readonly digest: (rel: string) => Effect.Effect<string, WorkspaceError>;
    readonly publish: (temp: string, dest: string) => Effect.Effect<void, WorkspaceError>;
  }
>()("cutfac/Workspace") {
  /** Open the workspace whose cutfac.yaml is in `start` or the nearest parent. */
  static readonly layer = (start: string) => Layer.effect(Workspace, open(start));
}

export type WorkspaceService = Workspace["Service"];

const IGNORED_SEGMENTS = new Set(["node_modules", "dist"]);

const PRIVATE_FILE = { flag: "wx", mode: 0o600 } as const;

const ignoredChange = (rel: string) =>
  rel.split("/").some((segment) => segment.startsWith(".") || IGNORED_SEGMENTS.has(segment));

/** Parse YAML text and decode it with `schema`. `label` names the source in errors. */
export const decodeYaml = Effect.fnUntraced(function* <A, I>(
  label: string,
  text: string,
  schema: Schema.Codec<A, I>,
) {
  const raw = yield* Effect.try({
    try: () => parse(text),
    catch: (cause) =>
      new WorkspaceError({ message: `${label} is not valid YAML: ${String(cause)}` }),
  });

  return yield* Schema.decodeUnknownEffect(schema)(raw ?? {}).pipe(
    Effect.mapError((error) => new WorkspaceError({ message: `${label}: ${error.message}` })),
  );
});

const open = Effect.fn("Workspace.open")(function* (start: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path | Crypto.Crypto>();
  const found = yield* findRootState(start);

  if (Option.isNone(found)) {
    return yield* new WorkspaceError({
      message: `No ${CONFIG_FILE} found in ${start} or any parent. Run \`cutfac init\` first.`,
    });
  }

  const { root, legacy } = found.value;

  if (legacy) yield* renameLegacyFiles(root);

  const abs = (rel: string) =>
    Effect.suspend(() => {
      if (path.isAbsolute(rel)) {
        return Effect.fail(
          new WorkspaceError({ message: `Expected a workspace-relative path, got ${rel}` }),
        );
      }

      const full = path.resolve(root, rel);

      if (full !== root && !full.startsWith(root + path.sep)) {
        return Effect.fail(new WorkspaceError({ message: `Path escapes the workspace: ${rel}` }));
      }

      if (rel.split(/[\\/]/).some((name) => byteLength(name) > MAX_FILE_NAME_BYTES)) {
        return Effect.fail(
          new WorkspaceError({
            message: `A name in ${rel} is longer than the ${MAX_FILE_NAME_BYTES} bytes a file name can have`,
          }),
        );
      }

      return Effect.succeed(full);
    });

  const rel = (full: string) => path.relative(root, full).split(path.sep).join("/");

  const ensureParent = (full: string, relPath: string) =>
    fs
      .makeDirectory(path.dirname(full), { recursive: true })
      .pipe(Effect.mapError(fileFailure("create the folder for", relPath)));

  const replace = (
    relPath: string,
    full: string,
    write: (temp: string) => Effect.Effect<void, PlatformError>,
  ) =>
    replaceFile(full, write).pipe(
      Effect.provideContext(services),
      Effect.mapError(fileFailure("write", relPath)),
    );

  const exists = Effect.fn("Workspace.exists")(function* (relPath: string) {
    const full = yield* abs(relPath);

    return yield* fs.exists(full).pipe(Effect.mapError(fileFailure("check", relPath)));
  });

  const readText = Effect.fn("Workspace.readText")(function* (relPath: string) {
    const full = yield* abs(relPath);

    return yield* fs.readFileString(full).pipe(Effect.mapError(fileFailure("read", relPath)));
  });

  const writeText = Effect.fn("Workspace.writeText")(function* (relPath: string, text: string) {
    const full = yield* abs(relPath);
    yield* ensureParent(full, relPath);
    yield* replace(relPath, full, (temp) => fs.writeFileString(temp, text));
  });

  const replacePrivateText = Effect.fn("Workspace.replacePrivateText")(function* (
    relPath: string,
    text: string,
  ) {
    const full = yield* abs(relPath);
    const info = yield* fs.stat(full).pipe(Effect.mapError(fileFailure("read", relPath)));

    if ((info.mode & 0o600) !== 0o600)
      return yield* new WorkspaceError({ message: `Refusing ${relPath}: owner rw required` });

    yield* replace(relPath, full, (temp) => fs.writeFileString(temp, text, PRIVATE_FILE));
  });

  const writeBytes = Effect.fn("Workspace.writeBytes")(function* (
    relPath: string,
    bytes: Uint8Array,
  ) {
    const full = yield* abs(relPath);
    yield* ensureParent(full, relPath);
    yield* replace(relPath, full, (temp) => fs.writeFile(temp, bytes));
  });

  const readYaml = Effect.fn("Workspace.readYaml")(function* <A, I>(
    relPath: string,
    schema: Schema.Codec<A, I>,
  ) {
    const text = yield* readText(relPath);

    return yield* decodeYaml(relPath, text, schema);
  });

  const writeYaml = Effect.fn("Workspace.writeYaml")(function* <A, I>(
    relPath: string,
    schema: Schema.Codec<A, I>,
    value: A,
  ) {
    const encoded = yield* Schema.encodeEffect(schema)(value).pipe(
      Effect.mapError((error) => new WorkspaceError({ message: `${relPath}: ${error.message}` })),
    );

    yield* writeText(relPath, stringify(encoded, { lineWidth: 100 }));
  });

  const mkdir = Effect.fn("Workspace.mkdir")(function* (relPath: string) {
    const full = yield* abs(relPath);
    yield* fs
      .makeDirectory(full, { recursive: true })
      .pipe(Effect.mapError(fileFailure("create", relPath)));
  });

  const claimed = (relPath: string, create: (full: string) => Effect.Effect<void, PlatformError>) =>
    Effect.gen(function* () {
      const full = yield* abs(relPath);
      yield* ensureParent(full, relPath);

      return yield* create(full).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => Predicate.isTagged(error.reason, "AlreadyExists"),
          () => Effect.succeed(false),
        ),
        Effect.mapError(fileFailure("create", relPath)),
      );
    });

  const claimFolder = Effect.fn("Workspace.claimFolder")((relPath: string) =>
    claimed(relPath, (full) => fs.makeDirectory(full)),
  );

  const claimFile = Effect.fn("Workspace.claimFile")(
    (relPath: string, contents = "", access?: "private") =>
      claimed(relPath, (full) =>
        fs.writeFileString(full, contents, access === "private" ? PRIVATE_FILE : { flag: "wx" }),
      ),
  );

  const copy = Effect.fn("Workspace.copy")(function* (fromRel: string, toRel: string) {
    const from = yield* abs(fromRel);
    const to = yield* abs(toRel);
    yield* ensureParent(to, toRel);
    yield* fs.copyFile(from, to).pipe(Effect.mapError(fileFailure(`copy ${fromRel} to`, toRel)));
  });

  const copyTree = Effect.fn("Workspace.copyTree")(function* (fromRel: string, toRel: string) {
    const from = yield* abs(fromRel);
    const to = yield* abs(toRel);
    yield* ensureParent(to, toRel);
    yield* fs
      .copy(from, to, { overwrite: false })
      .pipe(Effect.mapError(fileFailure(`copy ${fromRel} to`, toRel)));
  });

  const importFile = Effect.fn("Workspace.importFile")(function* (from: ImportSource, to: string) {
    const full = yield* abs(to);
    yield* ensureParent(full, to);
    yield* replace(to, full, (temp) =>
      Stream.isStream(from)
        ? Stream.run(from, fs.sink(temp, { flag: "wx" }))
        : fs.copyFile(from, temp),
    );
  });

  const statFull = (full: string, relPath: string) =>
    fs.stat(full).pipe(
      Effect.mapError(fileFailure("read", relPath)),
      Effect.map((info) => ({
        dir: info.type === "Directory",
        size: Number(info.size),
        mtime: Option.match(info.mtime, { onNone: () => 0, onSome: (date) => date.getTime() }),
      })),
    );

  const stat = Effect.fn("Workspace.stat")(function* (relPath: string) {
    const full = yield* abs(relPath);
    const info = yield* statFull(full, relPath);

    return { size: info.size, mtime: info.mtime };
  });

  const list = Effect.fn("Workspace.list")(function* (relPath: string) {
    const full = yield* abs(relPath);

    if (!(yield* fs.exists(full).pipe(Effect.mapError(fileFailure("check", relPath))))) return [];
    const names = yield* fs.readDirectory(full).pipe(Effect.mapError(fileFailure("list", relPath)));

    const visible = names
      .filter((name) => !name.startsWith("."))
      .toSorted((a, b) => a.localeCompare(b));

    // A file can disappear between listing and stat while an agent works; skip it.
    const entries = yield* Effect.forEach(
      visible,
      (name) =>
        statFull(path.join(full, name), `${relPath}/${name}`).pipe(
          Effect.map((info): Entry => ({ name, ...info })),
          Effect.option,
        ),
      { concurrency: 16 },
    );

    return entries.flatMap((entry) => Option.toArray(entry));
  });

  const remove = Effect.fn("Workspace.remove")(function* (relPath: string) {
    const full = yield* abs(relPath);
    yield* fs
      .remove(full, { recursive: true, force: true })
      .pipe(Effect.mapError(fileFailure("remove", relPath)));
  });

  const peek = Effect.fn("Workspace.peek")(function* (full: string) {
    const info = yield* fs.stat(full).pipe(Effect.mapError(fileFailure("read", full)));

    if (info.type !== "Directory") {
      const file: Peek = { dir: false };

      return file;
    }

    const names = yield* fs.readDirectory(full).pipe(Effect.mapError(fileFailure("list", full)));

    const folder: Peek = {
      dir: true,
      names: names.filter((name) => !name.startsWith(".")).toSorted((a, b) => a.localeCompare(b)),
    };

    return folder;
  });

  const peekText = (full: string, maxBytes: number) =>
    fs
      .stream(full, { bytesToRead: maxBytes })
      .pipe(
        Stream.decodeText,
        Stream.mkString,
        Effect.mapError(fileFailure("read", full)),
        Effect.withSpan("Workspace.peekText"),
      );

  const peekBytes = (full: string, maxBytes: number) =>
    full.startsWith("/$bunfs/") || full.includes("~BUN")
      ? Effect.tryPromise({
          try: () => Bun.file(full).slice(0, maxBytes).bytes(),
          catch: () =>
            new WorkspaceError({ message: `Cannot read the bundled asset ${path.basename(full)}` }),
        })
      : fs
          .stream(full, { bytesToRead: maxBytes })
          .pipe(
            Stream.mkUint8Array,
            Effect.mapError(fileFailure("read", full)),
            Effect.withSpan("Workspace.peekBytes"),
          );

  const source = Stream.suspend(() => fs.watch(root, { recursive: true })).pipe(
    Stream.map((event) => event.path.split(path.sep).join("/")),
    Stream.catch((error) =>
      Stream.fromEffect(Effect.logWarning(`Not watching ${root}: ${error.message}`)).pipe(
        Stream.drain,
      ),
    ),
  );

  const hub = yield* changeHub(source, yield* Effect.scope, { anyChange: ANY_CHANGE });
  const changes = hub.subscribe((changed) => !ignoredChange(changed));

  const { stampOf, ...files } = yield* workspaceFiles({ root, abs, rel });

  // Bun can retain a descriptor per file watch. Follow a burst of atomic saves between folder events.
  const fileChanges = (file: string) =>
    changes.pipe(
      Stream.filter((changed) => changed === file || changed === ANY_CHANGE),
      Stream.switchMap(() =>
        Stream.tick("16 millis").pipe(
          Stream.take(28),
          Stream.mapEffect(() => stampOf(file).pipe(Effect.orElseSucceed(() => ""))),
          Stream.takeUntil((stamp) => !canMemoize(stamp)),
        ),
      ),
      Stream.changesWith((before, after) => canMemoize(before) && before === after),
      Stream.as(undefined),
    );

  const config = yield* readYaml(CONFIG_FILE, WorkspaceConfig);
  const locks = new Map<string, Semaphore.Semaphore>();

  const exclusive = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const lock = locks.get(key) ?? Semaphore.makeUnsafe(1);
      locks.set(key, lock);

      return lock.withPermits(1)(effect);
    });

  return Workspace.of({
    root,
    config,
    abs,
    rel,
    exists,
    readText,
    writeText,
    replacePrivateText,
    writeBytes,
    readYaml,
    writeYaml,
    mkdir,
    claimFolder,
    claimFile,
    copy,
    copyTree,
    importFile,
    stat,
    list,
    remove,
    peek,
    peekText,
    peekBytes,
    exclusive,
    changes,
    watchChanges: hub.subscribe,
    fileChanges,
    fastIdentity: (file) =>
      stampOf(file).pipe(
        Effect.map((stamp) => (canMemoize(stamp) ? Option.some(stamp) : Option.none<string>())),
      ),
    ...files,
  });
});

/** Names of the folders directly under `rel` that hold `file`, sorted by name. */
export const foldersWith = Effect.fn("Workspace.foldersWith")(function* (
  rel: string,
  file: string,
) {
  const ws = yield* Workspace;
  const entries = yield* ws.list(rel);

  // Effect.filter keeps matches in the order their checks finish; this keeps the listing's order.
  const found = yield* Effect.forEach(
    entries.filter((entry) => entry.dir),
    (entry) =>
      Effect.map(ws.exists(`${rel}/${entry.name}/${file}`), (has) => (has ? [entry.name] : [])),
    { concurrency: 8 },
  );

  return found.flat();
});
