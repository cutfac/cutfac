import { tmpdir } from "node:os";

import {
  Clock,
  Context,
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Random,
  Schedule,
  Schema,
} from "effect";

import { fileIdentity, physicalPath } from "./codexConfig.ts";
import { sha256 } from "./crypto.ts";
import { processAlive, run, STOP_GRACE } from "./process.ts";

/** How long a lock with no owner yet, or a breaker, may stand before it counts as abandoned. */
const UNOWNED_MS = 30_000;

/** Longer than any live holder keeps the lock, since every command it runs meanwhile is bounded. */
const ABANDONED_MS = 600_000;

/** How long, in milliseconds, to wait for another Cutfac to finish with Codex's config. */
export const CodexLockWait = Context.Reference<number>("cutfac/CodexLockWait", {
  defaultValue: () => 10_000,
});

/** How long, in milliseconds, one `codex` command may run while the lock is held. */
export const CodexCommandTimeout = Context.Reference<number>("cutfac/CodexCommandTimeout", {
  defaultValue: () => 30_000,
});

export class CodexConfigBusy extends Schema.TaggedError<CodexConfigBusy>()("CodexConfigBusy", {
  message: Schema.String,
}) {}

class Held extends Schema.TaggedError<Held>()("Held", {}) {}

/**
 * The lock on the Codex config `file`, in the temp folder so nothing is written beside it. It is
 * named after the folder the config really is in, or the Codex folder, by device and inode, so
 * every path to one config, through links or in another case, gets the same lock.
 */
export const codexLockPath = Effect.fn("codexLock.path")(function* (file: string) {
  const path = yield* Path.Path;
  const target = Option.map(yield* physicalPath(file), path.dirname);

  for (const folder of [...Option.toArray(target), path.dirname(file)]) {
    const key = yield* fileIdentity(folder);

    if (Option.isSome(key)) return `${tmpdir()}/cutfac-codex-${key.value}.lock`;
  }

  return `${tmpdir()}/cutfac-codex-${(yield* sha256(file)).slice(0, 12)}.lock`;
});

const decodePid = Schema.decodeUnknownOption(Schema.FiniteFromString.check(Schema.isInt()));

/** The lock's owner file: the holder's pid, then its token. */
const ownerOf = (lock: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => Effect.option(fs.readFileString(`${lock}/owner`)));

/** Whether `path` was last changed more than `ms` ago. */
const olderThan = Effect.fnUntraced(function* (path: string, ms: number) {
  const fs = yield* FileSystem.FileSystem;
  const mtime = Option.flatMap(yield* Effect.option(fs.stat(path)), (info) => info.mtime);
  const now = yield* Clock.currentTimeMillis;

  return Option.exists(mtime, (at) => now - at.getTime() > ms);
});

/**
 * The owner `lock` was judged abandoned with: its holder is gone, it got no owner in time, or it
 * has stood longer than any live holder can, which a reused pid can't hide. None while it is held.
 */
const abandonedOwner = Effect.fnUntraced(function* (lock: string) {
  const owner = yield* ownerOf(lock);
  const pid = Option.flatMap(owner, (text) => decodePid(text.split("\n")[0]));
  const dead = Option.isSome(pid) && !(yield* processAlive(pid.value));
  const unowned = Option.isNone(pid) && (yield* olderThan(lock, UNOWNED_MS));

  return dead || unowned || (yield* olderThan(lock, ABANDONED_MS))
    ? Option.some(owner)
    : Option.none();
});

/**
 * Remove `lock`, judged abandoned with `judged` as its owner, under `<lock>.breaker`, which one
 * Cutfac at a time holds, and only while it still has that owner, so a lock taken meanwhile stays.
 * A breaker left by a Cutfac that died while breaking is removed once it is old enough.
 */
export const breakAbandoned = Effect.fn("codexLock.break")(function* (
  lock: string,
  judged: Option.Option<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const breaker = `${lock}.breaker`;
  const clear = (folder: string) => Effect.ignore(fs.remove(folder, { recursive: true }));

  if (!(yield* Effect.isSuccess(fs.makeDirectory(breaker)))) {
    if (yield* olderThan(breaker, UNOWNED_MS)) yield* clear(breaker);

    return;
  }

  const owner = yield* ownerOf(lock);

  const still = Option.match(judged, {
    onSome: (text) => Effect.succeed(Option.contains(owner, text)),
    onNone: () => (Option.isNone(owner) ? olderThan(lock, UNOWNED_MS) : Effect.succeed(false)),
  });

  yield* Effect.when(clear(lock), still).pipe(Effect.ensuring(clear(breaker)));
});

/** Take `lock`; while another has it, fail `Held`, first breaking it when it was abandoned. */
const take = Effect.fnUntraced(function* (lock: string, token: string) {
  const fs = yield* FileSystem.FileSystem;

  const broke = (error: { message: string }) =>
    new CodexConfigBusy({ message: `Could not lock ${lock}: ${error.message}` });

  const made = yield* fs.makeDirectory(lock).pipe(
    Effect.as(true),
    Effect.catchReason(
      "PlatformError",
      "AlreadyExists",
      () => Effect.succeed(false),
      (_, error) => Effect.fail(broke(error)),
    ),
  );

  if (made) {
    return yield* fs.writeFileString(`${lock}/owner`, `${process.pid}\n${token}`).pipe(
      Effect.tapError(() => Effect.ignore(fs.remove(lock, { recursive: true }))),
      Effect.mapError(broke),
    );
  }

  const abandoned = yield* abandonedOwner(lock);

  if (Option.isSome(abandoned)) yield* breakAbandoned(lock, abandoned.value);

  return yield* new Held();
});

/**
 * `effect` run while no other Cutfac changes the Codex config `file`: it waits a while for another
 * to finish, then fails with `CodexConfigBusy`, having run nothing.
 */
export const withCodexLock = <A, E, R>(file: string, effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(codexLockPath(file), (lock) => withLockPath(lock, file, effect));

export const withLockPath = <A, E, R>(
  lock: string,
  label: string,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const wait = yield* CodexLockWait;
    const token = `${process.pid}-${yield* Random.nextInt}-${yield* Clock.currentTimeMillis}`;
    const busy = new CodexConfigBusy({ message: `Another Cutfac is changing ${label}; try again` });

    const retry = Schedule.spaced("50 millis").pipe(
      Schedule.while(({ elapsed }) => elapsed < wait),
    );

    const acquire = take(lock, token).pipe(
      Effect.retry({ schedule: Schedule.jittered(retry), while: Predicate.isTagged("Held") }),
      Effect.catchTag("Held", () => Effect.fail(busy)),
    );

    const release = Effect.flatMap(ownerOf(lock), (owner) =>
      Option.exists(owner, (text) => text.split("\n")[1] === token)
        ? Effect.ignore(fs.remove(lock, { recursive: true }))
        : Effect.void,
    );

    return yield* Effect.acquireUseRelease(
      acquire,
      () => effect,
      () => release,
    );
  });

/**
 * `codex args`, run while the lock is held, stopped once it has run `CodexCommandTimeout`, and
 * killed if it ignores that, which counts as a failed command, so no holder keeps the lock long.
 */
export const runCodexLocked = Effect.fn("codexLock.runCodex")(function* (
  bin: string,
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>>,
) {
  const limit = yield* CodexCommandTimeout;
  const command = ["codex", ...args.slice(0, 2)].join(" ");

  return yield* run(bin, args, { env, forceKillAfter: STOP_GRACE }).pipe(
    Effect.timeoutOrElse({
      duration: limit,
      orElse: () =>
        Effect.succeed({
          code: 124,
          stdout: "",
          stderr: `${command} took longer than ${limit / 1000} s, so Cutfac stopped it`,
        }),
    }),
  );
});
