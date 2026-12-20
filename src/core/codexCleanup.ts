import { Effect, FileSystem, Option, Path } from "effect";

import {
  type CodexEntry,
  codexConfigFile,
  presence,
  readCodexConfig,
  sameLaunch,
} from "./codexConfig.ts";
import { inTempFolder } from "./codexEntries.ts";
import { runCodexLocked, withCodexLock } from "./codexLock.ts";
import { CommandFailed } from "./errors.ts";
import { which } from "./process.ts";

/** What the cleanup does with one of Cutfac's entries, and why. */
export type Verdict =
  | {
      readonly remove: true;
      readonly reason: "missing root" | "temporary folder" | "launch missing";
    }
  | { readonly remove: false; readonly reason: "live" | "volume not mounted" | "could not check" };

type Removed = Extract<Verdict, { remove: true }>["reason"];

const removed = (reason: Removed): Verdict => ({ remove: true, reason });

const kept = (reason: Extract<Verdict, { remove: false }>["reason"]): Verdict => ({
  remove: false,
  reason,
});

/** The volume `root` is on when macOS mounts it under `/Volumes`, which matches in any case. */
function volumeOf(root: string) {
  const [, top, name] = root.split("/");

  return top?.toLowerCase() === "volumes" && name !== undefined && name !== ""
    ? Option.some(`/${top}/${name}`)
    : Option.none<string>();
}

const SCRIPT = /\.[cm]?[jt]s$/;

/** What an entry's launch starts that can go missing: its script, or the program given by path. */
function launchFile(path: Path.Path, entry: CodexEntry) {
  const script = entry.args.slice(0, -3).find((arg) => path.isAbsolute(arg) && SCRIPT.test(arg));

  if (script !== undefined) return Option.some(script);

  return path.isAbsolute(entry.command) ? Option.some(entry.command) : Option.none<string>();
}

/**
 * `reason` when `full`, which a stat didn't find, is surely gone: the folder it was in is there,
 * and it isn't a link to somewhere that isn't, like a drive that isn't connected.
 */
const goneFrom = Effect.fnUntraced(function* (full: string, reason: Removed) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const parent = yield* presence(fs.stat(path.dirname(full)));
  const link = yield* presence(fs.readLink(full));

  return parent === "here" && link === "missing" ? removed(reason) : kept("could not check");
});

/**
 * Whether `entry` is dead: its root is gone or temporary, or what it launches is gone. An entry is
 * kept whenever that can't be told for sure, as for a root on a drive that isn't connected.
 */
const judge = Effect.fnUntraced(function* (entry: CodexEntry) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  if (yield* inTempFolder(entry.root)) return removed("temporary folder");
  const root = path.resolve(entry.root);
  const found = yield* presence(fs.stat(root));

  if (found === "unknown") return kept("could not check");

  if (found === "missing") {
    const volume = volumeOf(root);
    const mounted = Option.isSome(volume) ? yield* presence(fs.stat(volume.value)) : "here";

    if (mounted === "here") return yield* goneFrom(root, "missing root");

    return kept(mounted === "missing" ? "volume not mounted" : "could not check");
  }

  const file = Option.map(launchFile(path, entry), (launch) => path.resolve(launch));

  if (Option.isNone(file)) return kept("live");
  const launch = yield* presence(fs.stat(file.value));

  if (launch === "missing") return yield* goneFrom(file.value, "launch missing");

  return kept(launch === "here" ? "live" : "could not check");
});

export type Judged = Verdict & { readonly entry: CodexEntry };

/** An entry Codex couldn't remove, and what it said. */
export interface CleanupFailure {
  readonly name: string;
  readonly detail: string;
}

/**
 * Remove the dead `entry` through Codex's CLI, unless, read and judged again just before, it is no
 * longer the same launch or no longer dead: its folder may have come back meanwhile.
 */
const removeDead = Effect.fnUntraced(function* (codex: string, entry: CodexEntry) {
  const now = yield* readCodexConfig();

  const current = now.owned.find(
    (theirs) => theirs.name === entry.name && sameLaunch(theirs, entry),
  );

  if (current === undefined || !(yield* judge(current)).remove) {
    return { outcome: "changed" } as const;
  }

  const result = yield* runCodexLocked(codex, ["mcp", "remove", entry.name], now.env);

  if (result.code === 0) return { outcome: "removed" } as const;

  return { outcome: "failed", detail: `${result.stdout}${result.stderr}`.trim() } as const;
});

/** Cutfac's entries in the user's Codex config, each with whether it is dead and why. */
const judgeAll = Effect.fnUntraced(function* () {
  const config = yield* readCodexConfig();

  const verdicts = yield* Effect.forEach(config.owned, (entry) =>
    Effect.map(judge(entry), (verdict): Judged => ({ ...verdict, entry })),
  );

  const failed: ReadonlyArray<CleanupFailure> = [];
  const changed: ReadonlyArray<string> = [];

  return { file: config.file, verdicts, failed, changed };
});

/** Judge every entry and remove the dead ones, with no other Cutfac changing the config. */
const removeAllDead = Effect.fnUntraced(function* () {
  const judged = yield* judgeAll();
  const dead = judged.verdicts.flatMap(({ remove, entry }) => (remove ? [entry] : []));

  if (dead.length === 0) return judged;
  const codex = yield* which("codex");

  if (Option.isNone(codex)) {
    return yield* new CommandFailed({
      message: "codex CLI not found on PATH; nothing was removed",
    });
  }

  const outcomes = yield* Effect.forEach(dead, (entry) =>
    Effect.map(removeDead(codex.value, entry), (done) => ({ name: entry.name, done })),
  );

  const changed = outcomes.flatMap(({ name, done }) => (done.outcome === "changed" ? [name] : []));

  const failed = outcomes.flatMap(({ name, done }): ReadonlyArray<CleanupFailure> =>
    done.outcome === "failed" ? [{ name, detail: done.detail }] : [],
  );

  return { ...judged, failed, changed };
});

/**
 * Cutfac's entries in the user's Codex config, each with whether it is dead and why, and with
 * `apply`, the dead ones removed through Codex's CLI while holding the lock other Cutfacs take to
 * change it: `failed` has those Codex couldn't remove, and `changed` those left because they
 * changed since they were judged. A dry run takes no lock.
 */
export const codexCleanup = Effect.fn("codexCleanup.run")(function* (apply: boolean) {
  if (!apply) return yield* judgeAll();
  const { file } = yield* codexConfigFile();

  return yield* withCodexLock(file, removeAllDead()).pipe(
    Effect.catchTag("CodexConfigBusy", (busy) =>
      Effect.fail(new CommandFailed({ message: `${busy.message}; nothing was removed` })),
    ),
  );
});
