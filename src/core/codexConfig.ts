import { Effect, FileSystem, Option, Path, Predicate, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";

import { fromTomlString } from "./configText.ts";
import { envVar } from "./env.ts";
import { WorkspaceError } from "./errors.ts";
import { isCodexEntryName } from "./serverNames.ts";

/** A server in the user's Codex config that Cutfac registered. */
export interface CodexEntry {
  readonly name: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** The workspace it starts the server for. */
  readonly root: string;
}

/** The user's Codex config: every server name in it, and the entries Cutfac registered. */
export interface CodexConfig {
  readonly file: string;
  /**
   * What `codex` runs with to use this same config: CODEX_HOME resolved, when the user set it, or
   * unset, so Codex uses its default folder, which is this one.
   */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly names: ReadonlySet<string>;
  readonly owned: ReadonlyArray<CodexEntry>;
}

export type Presence = "here" | "missing" | "unknown";

/** Whether `look`, a stat or the like, found something, found nothing, or couldn't tell. */
export const presence = (look: Effect.Effect<unknown, PlatformError>) =>
  Effect.match(look, {
    onSuccess: (): Presence => "here",
    onFailure: (error): Presence =>
      Predicate.isTagged(error.reason, "NotFound") ? "missing" : "unknown",
  });

const MAX_LINKS = 40;

/** `rest`, the parts of a path, followed from `current` one at a time. */
const follow = (
  current: string,
  rest: ReadonlyArray<string>,
  links: number,
): Effect.Effect<Option.Option<string>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const [part, ...after] = rest;

    if (part === undefined) return Option.some(current);

    if (part === "" || part === ".") return yield* follow(current, after, links);

    if (part === "..") return yield* follow(path.dirname(current), after, links);
    const next = path.join(current, part);
    const target = yield* Effect.option(fs.readLink(next));

    if (Option.isSome(target)) {
      if (links >= MAX_LINKS) return Option.none<string>();
      const from = path.isAbsolute(target.value) ? "/" : current;

      return yield* follow(from, [...target.value.split("/"), ...after], links + 1);
    }

    const info = yield* Effect.option(fs.stat(next));

    if (Option.isNone(info) || (after.length > 0 && info.value.type !== "Directory")) {
      return Option.none<string>();
    }

    return yield* follow(next, after, links);
  });

/**
 * The absolute path `full` names once every link in it is followed, as the system's realpath and
 * Codex resolve it: a `..` after a link leaves the folder the link leads to. Node's realpath takes
 * the `..` out first, which can name another folder. None when part of it is missing, or a part
 * before the last isn't a folder.
 */
export const physicalPath = (full: string) => follow("/", full.split("/"), 0);

const decodeDocument = Schema.decodeUnknownOption(
  fromTomlString(Schema.Record(Schema.String, Schema.Unknown)),
);

const decodeTables = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));

const decodeLaunch = Schema.decodeUnknownOption(
  Schema.Struct({ command: Schema.String, args: Schema.Array(Schema.String) }),
);

/** The root `args` start the server for, when they end as Cutfac registers one, with no run. */
export function registeredRoot(path: Path.Path, args: ReadonlyArray<string>) {
  const [mcp, flag, root] = args.slice(-3);

  return mcp === "mcp" && flag === "--workspace" && root !== undefined && path.isAbsolute(root)
    ? Option.some(root)
    : Option.none();
}

const unresolved = (message: string) => new WorkspaceError({ message });

/**
 * Codex's own folder, CODEX_HOME when the user set it, which must exist, or `~/.codex`, and what
 * `codex` runs with to use that very folder: CODEX_HOME set to it once it exists, as Codex may
 * resolve HOME another way; unset while it doesn't, so Codex makes its own the first time. A
 * `~/.codex` that Codex or another Cutfac makes while this one looks is looked up again.
 */
const codexFolder = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const explicit = yield* envVar("CODEX_HOME");

  if (Option.isSome(explicit)) {
    const given = explicit.value;
    const dir = yield* physicalPath(path.isAbsolute(given) ? given : `${path.resolve()}/${given}`);

    if (Option.isNone(dir)) {
      return yield* unresolved(
        `CODEX_HOME is ${given}, which doesn't lead to a folder; Codex won't use it`,
      );
    }

    return { dir: dir.value, env: { CODEX_HOME: dir.value } };
  }

  const home = yield* envVar("HOME");

  if (Option.isNone(home)) {
    return yield* unresolved("Could not find Codex's config: neither CODEX_HOME nor HOME is set");
  }

  const realHome = Option.getOrElse(yield* physicalPath(home.value), () => home.value);
  const dir = path.join(realHome, ".codex");

  const found = Effect.map(
    physicalPath(dir),
    Option.map((real) => ({ dir: real, env: { CODEX_HOME: real } })),
  );

  const real = yield* found;

  if (Option.isSome(real)) return real.value;

  if ((yield* presence(fs.readLink(dir))) === "missing") {
    return { dir, env: { CODEX_HOME: undefined } };
  }

  const made = yield* found;

  if (Option.isSome(made)) return made.value;

  return yield* unresolved(`Could not tell which folder ${dir} is, so Cutfac leaves it alone`);
});

/**
 * Make `~/.codex` when CODEX_HOME isn't set and Codex hasn't made it yet, as Codex would when it
 * starts, so the folder Cutfac locks and hands Codex is there before Cutfac changes the config.
 */
export const ensureCodexFolder = Effect.fn("codexConfig.ensureFolder")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { dir, env } = yield* codexFolder();

  if (env.CODEX_HOME !== undefined) return;

  yield* fs.makeDirectory(dir).pipe(
    Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.void),
    Effect.mapError((error) => unresolved(`Could not make ${dir}: ${error.message}`)),
  );
});

/** The Codex config file Codex uses, by its real path, and what `codex` runs with to use it. */
export const codexConfigFile = Effect.fn("codexConfig.file")(function* () {
  const path = yield* Path.Path;
  const { dir, env } = yield* codexFolder();

  return { file: path.join(dir, "config.toml"), env };
});

/** A config that isn't there yet, unless `file` is a link to one that is gone. */
const noConfig = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => presence(fs.readLink(file))).pipe(
    Effect.flatMap((link) =>
      link === "missing"
        ? Effect.succeed("")
        : Effect.fail(
            unresolved(`${file} links to a file that isn't there; Cutfac leaves it alone`),
          ),
    ),
  );

/**
 * The user's Codex config, read and never written: Cutfac's entries are its own only when named
 * as its own and started as Cutfac starts one, so an entry the user wrote is never taken for one.
 */
export const readCodexConfig = Effect.fn("codexConfig.read")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { file, env } = yield* codexConfigFile();

  const text = yield* fs
    .readFileString(file)
    .pipe(
      Effect.catch((error) =>
        Predicate.isTagged(error.reason, "NotFound")
          ? noConfig(file)
          : Effect.fail(unresolved(`Could not read ${file}: ${error.message}`)),
      ),
    );

  const document = decodeDocument(text);

  if (Option.isNone(document)) {
    return yield* unresolved(`Couldn't parse ${file}, so Cutfac left it alone`);
  }

  const tables = Option.getOrElse(decodeTables(document.value["mcp_servers"]), () => ({}));

  const owned = Object.entries(tables).flatMap(([name, table]): ReadonlyArray<CodexEntry> => {
    if (!isCodexEntryName(name)) return [];

    const entry = Option.flatMap(decodeLaunch(table), ({ command, args }) =>
      Option.map(registeredRoot(path, args), (root) => ({ name, command, args, root })),
    );

    return Option.toArray(entry);
  });

  const config: CodexConfig = { file, env, names: new Set(Object.keys(tables)), owned };

  return config;
});

/** Whether `a` and `b` start the same command with the same arguments. */
export const sameLaunch = (a: Pick<CodexEntry, "command" | "args">, b: typeof a) =>
  a.command === b.command &&
  a.args.length === b.args.length &&
  a.args.every((arg, i) => arg === b.args[i]);

/** `root` made absolute, and the folder it is once its links are followed, or as made absolute. */
export const namesOf = Effect.fnUntraced(function* (root: string) {
  const path = yield* Path.Path;
  const resolved = path.resolve(root);
  const absolute = path.isAbsolute(root) ? root : `${path.resolve()}/${root}`;
  const real = Option.getOrElse(yield* physicalPath(absolute), () => resolved);

  return [resolved, real] as const;
});

/** The device and inode of what `path` names, links followed; none when it can't be read. */
export const fileIdentity = (path: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    Effect.map(
      Effect.option(fs.stat(path)),
      Option.flatMap(({ dev, ino }) => Option.map(ino, (n) => `${dev}-${n}`)),
    ),
  );

/**
 * Whether `a` and `b` are the same folder: the same device and inode, which holds however the
 * volume lets it be spelled, in another case or Unicode form; else the same path, links followed.
 */
export const sameFolder = Effect.fnUntraced(function* (a: string, b: string) {
  const [idA, idB] = [yield* fileIdentity(a), yield* fileIdentity(b)];

  if (Option.isSome(idA) && Option.isSome(idB)) return idA.value === idB.value;
  const [[, realA], [, realB]] = [yield* namesOf(a), yield* namesOf(b)];

  return realA === realB;
});

/** The entries in `owned` that start the server for `root`, the same folder. */
export const entriesFor = Effect.fnUntraced(function* (
  owned: ReadonlyArray<CodexEntry>,
  root: string,
) {
  return yield* Effect.filter(owned, (entry) => sameFolder(entry.root, root));
});
