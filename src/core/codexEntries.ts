import { tmpdir } from "node:os";

import { Context, Effect, Option } from "effect";

import type { AgentConnection, McpLaunch } from "./agents.ts";
import {
  type CodexConfig,
  type CodexEntry,
  codexConfigFile,
  entriesFor,
  ensureCodexFolder,
  namesOf,
  readCodexConfig,
  sameLaunch,
} from "./codexConfig.ts";
import { runCodexLocked, withCodexLock } from "./codexLock.ts";
import { sha256 } from "./crypto.ts";
import { envVar } from "./env.ts";
import { WorkspaceError } from "./errors.ts";

/** The folders a throwaway workspace lives in, which never gets an entry in the user's config. */
export const TempRoots = Context.Reference<ReadonlyArray<string>>("cutfac/TempRoots", {
  defaultValue: () => [tmpdir(), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"],
});

const within = (dir: string, folder: string) => dir === folder || dir.startsWith(`${folder}/`);

/** Whether `root`, by either of its names, is in one of the temporary folders. */
export const inTempFolder = Effect.fn("codexEntries.inTempFolder")(function* (root: string) {
  const temps = (yield* Effect.forEach(yield* TempRoots, namesOf)).flat();
  const names = yield* namesOf(root);

  return names.some((dir) => temps.some((temp) => within(dir, temp)));
});

/** Why `root` is a throwaway workspace, which gets no entry: its folder, or the app's. */
const whyTemporary = Effect.fnUntraced(function* (root: string) {
  if (yield* inTempFolder(root)) return Option.some("this workspace is in a temporary folder");
  const data = yield* envVar("CUTFAC_DESKTOP_DATA");

  if (Option.isNone(data) || !(yield* inTempFolder(data.value))) return Option.none<string>();

  return Option.some("Cutfac's data folder is in a temporary folder");
});

/** `preferred` marked with `root`'s real path, the name `root`'s entry has when others have it. */
export const markedName = Effect.fn("codexEntries.markedName")(function* (
  root: string,
  preferred: string,
) {
  const [, real] = yield* namesOf(root);

  return `${preferred}-${(yield* sha256(real)).slice(0, 6)}`;
});

/** The first name `root` may have that is its own in `config` or free; none when others have both. */
const nameFor = Effect.fnUntraced(function* (config: CodexConfig, root: string, preferred: string) {
  const mine = yield* entriesFor(config.owned, root);

  const usable = (name: string) =>
    mine.some((entry) => entry.name === name) || !config.names.has(name);

  return Option.fromUndefinedOr([preferred, yield* markedName(root, preferred)].find(usable));
});

const notConnected = (detail: string): AgentConnection => ({ agent: "codex", ok: false, detail });

const refused = (message: string) => new WorkspaceError({ message });

const output = (result: { readonly stdout: string; readonly stderr: string }) =>
  `${result.stdout}${result.stderr}`.trim();

/** Whether `config` has `launch` as Cutfac's entry `name`. */
const holds = (config: CodexConfig, name: string, launch: McpLaunch) =>
  config.owned.some((entry) => entry.name === name && sameLaunch(entry, launch));

/** Add `launch` under the name `root` may have in `config`, then read the config back. */
const addUnderOwnName = Effect.fnUntraced(function* (
  bin: string,
  launch: McpLaunch,
  root: string,
  preferred: string,
  config: CodexConfig,
) {
  const name = yield* nameFor(config, root, preferred);

  if (Option.isNone(name)) {
    return yield* refused(
      `Left ${config.file} alone: other servers there already have the names Cutfac would give this workspace.`,
    );
  }

  const add = ["mcp", "add", name.value, "--", launch.command, ...launch.args];
  const added = yield* runCodexLocked(bin, add, config.env);

  if (added.code !== 0) return yield* refused(output(added));
  const after = yield* readCodexConfig();

  return { name: name.value, after, held: holds(after, name.value, launch) };
});

/**
 * Remove `old`, an entry `root` had under another name, unless it changed since it was seen: a
 * program other than Cutfac may have given the name to something else. Says why it couldn't.
 */
const removeOld = Effect.fnUntraced(function* (bin: string, root: string, old: CodexEntry) {
  const now = yield* readCodexConfig();
  const still = yield* entriesFor(now.owned, root);

  if (!still.some((entry) => entry.name === old.name && sameLaunch(entry, old))) {
    return Option.none<string>();
  }

  const removed = yield* runCodexLocked(bin, ["mcp", "remove", old.name], now.env);

  return removed.code === 0 ? Option.none<string>() : Option.some(output(removed));
});

/** Register `root` with no other Cutfac changing the config meanwhile; see `registerCodex`. */
const registerLocked = Effect.fnUntraced(function* (
  bin: string,
  launch: McpLaunch,
  root: string,
  preferred: string,
) {
  const config = yield* readCodexConfig();
  const first = yield* addUnderOwnName(bin, launch, root, preferred, config);

  const final = first.held
    ? first
    : yield* addUnderOwnName(bin, launch, root, preferred, first.after);

  if (!final.held) {
    return notConnected(
      `Another program kept changing ${config.file} while Cutfac registered this workspace; connect again.`,
    );
  }

  const others = yield* entriesFor(final.after.owned, root);

  const failures = yield* Effect.forEach(
    others.filter((entry) => entry.name !== final.name),
    (old) =>
      Effect.map(
        removeOld(bin, root, old),
        Option.map((detail) => `"${old.name}" (${detail})`),
      ),
  );

  const failed = failures.flatMap(Option.toArray);
  const registered = `registered "${final.name}" in ${config.file}`;

  const connection: AgentConnection = {
    agent: "codex",
    ok: true,
    detail:
      failed.length === 0 ? registered : `${registered}, but couldn't remove ${failed.join(", ")}`,
  };

  return connection;
});

/**
 * Register the server for `root` in the user's Codex config under one name of its own, through
 * Codex's CLI, which replaces an entry of that name in place, holding the lock other Cutfacs take
 * to change it. It reads the config back, as a program other than Cutfac may have changed it, and
 * when the name was taken meanwhile, chooses once more. Only once it is in do the entries `root`
 * has under other names go, as from before a rename, each checked again first. A workspace in a
 * temporary folder gets none, and an entry of anyone else's is never replaced or removed.
 */
export const registerCodex = Effect.fn("codexEntries.register")(
  function* (bin: string, launch: McpLaunch, root: string, preferred: string) {
    const temporary = yield* whyTemporary(root);

    if (Option.isSome(temporary)) {
      return notConnected(
        `Left ~/.codex/config.toml alone: ${temporary.value}. Cutfac's own runs still reach it.`,
      );
    }

    yield* ensureCodexFolder();
    const { file } = yield* codexConfigFile();

    return yield* withCodexLock(file, registerLocked(bin, launch, root, preferred));
  },
  Effect.catchTags({
    WorkspaceError: (error) => Effect.succeed(notConnected(error.message)),
    CodexConfigBusy: (error) => Effect.succeed(notConnected(error.message)),
  }),
);

/**
 * The name of the entry Cutfac registered for `root`, `preferred` when it has that one; none when
 * there is none. Fails when the config can't be read.
 */
export const registeredName = Effect.fn("codexEntries.registeredName")(function* (
  root: string,
  preferred: string,
) {
  const config = yield* readCodexConfig();
  const mine = yield* entriesFor(config.owned, root);
  const entry = mine.find(({ name }) => name === preferred) ?? mine[0];

  return Option.map(Option.fromUndefinedOr(entry), ({ name }) => name);
});
