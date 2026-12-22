import { hostname } from "node:os";

import { Clock, Effect, Option, Predicate, Random, Schedule, Schema, type Scope } from "effect";

import type { WorkspaceError } from "./errors.ts";
import { processAlive } from "./process.ts";
import { nowIso } from "./time.ts";
import { Workspace, type WorkspaceService } from "./workspace.ts";

export class LockBusy extends Schema.TaggedError<LockBusy>()("LockBusy", { path: Schema.String }) {}

export class LockLost extends Schema.TaggedError<LockLost>()("LockLost", { path: Schema.String }) {}

export interface LockOptions {
  readonly staleMs?: number;
  readonly timeoutMs?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
}

export interface Lease {
  readonly path: string;
  /** Fails LockLost when meta.json no longer carries this lease's token (another process broke it). */
  readonly check: Effect.Effect<void, LockLost | WorkspaceError>;
}

const DEFAULTS = {
  staleMs: 60_000,
  timeoutMs: 0,
  baseDelayMs: 100,
  maxDelayMs: 2_000,
} as const;

type ResolvedOptions = Required<LockOptions>;

const HOSTNAME = hostname();

const nextToken = Effect.map(
  Effect.all([Clock.currentTimeNanos, Random.nextInt, Random.nextInt]),
  ([at, a, b]) => `${HOSTNAME}:${process.pid}:${at}:${a.toString(36)}${b.toString(36)}`,
);

class NotAcquired extends Schema.TaggedError<NotAcquired>()("NotAcquired", {}) {}

const LockMeta = Schema.fromJsonString(
  Schema.Struct({
    token: Schema.String,
    pid: Schema.Finite,
    hostname: Schema.String,
    createdAt: Schema.String,
  }),
);

type LockMeta = typeof LockMeta.Type;

const decodeMeta = Schema.decodeUnknownOption(LockMeta);

const readMeta = (ws: WorkspaceService, metaRel: string) =>
  Effect.option(ws.readText(metaRel)).pipe(
    Effect.map((text) => Option.flatMap(text, (raw) => decodeMeta(raw))),
  );

const retrySchedule = (options: ResolvedOptions) =>
  Schedule.min([
    Schedule.exponential(options.baseDelayMs, 1.7),
    Schedule.spaced(options.maxDelayMs),
  ]).pipe(
    Schedule.jittered,
    Schedule.while((meta) => meta.elapsed < options.timeoutMs),
  );

const cleanBreaker = Effect.fnUntraced(function* (
  ws: WorkspaceService,
  breaker: string,
  staleMs: number,
) {
  const info = yield* Effect.option(ws.stat(breaker));

  if (Option.isNone(info)) return;
  const now = yield* Clock.currentTimeMillis;

  if (now - info.value.mtime > staleMs) yield* ws.remove(breaker).pipe(Effect.ignore);
});

const lockIsStale = Effect.fnUntraced(function* (
  ws: WorkspaceService,
  rel: string,
  staleMs: number,
) {
  const now = yield* Clock.currentTimeMillis;
  const legacy = yield* Effect.option(ws.readText(rel));

  if (Option.isSome(legacy)) {
    const owner = Schema.decodeOption(
      Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
    )(legacy.value);

    if (Option.isSome(owner) && !(yield* processAlive(owner.value))) return true;
    const info = yield* Effect.option(ws.stat(rel));

    return Option.isSome(info) && now - info.value.mtime > staleMs;
  }

  const meta = yield* readMeta(ws, `${rel}/meta.json`);

  if (
    Option.isSome(meta) &&
    meta.value.hostname === HOSTNAME &&
    !(yield* processAlive(meta.value.pid))
  )
    return true;

  const heartbeat = yield* Effect.option(ws.stat(`${rel}/heartbeat`));

  if (Option.isSome(heartbeat)) return now - heartbeat.value.mtime > staleMs;
  const metaStat = yield* Effect.option(ws.stat(`${rel}/meta.json`));

  if (Option.isSome(metaStat)) return now - metaStat.value.mtime > staleMs;
  const entry = yield* Effect.option(ws.stat(rel));

  if (Option.isNone(entry)) return false;

  return now - entry.value.mtime > staleMs;
});

interface Handle {
  readonly rel: string;
  readonly token: string;
  readonly metaRel: string;
}

const tryAcquire = Effect.fnUntraced(function* (
  rel: string,
  options: ResolvedOptions,
): Effect.fn.Return<Handle, NotAcquired | LockBusy | WorkspaceError, Workspace> {
  const ws = yield* Workspace;
  const created = yield* ws.claimFolder(rel);

  if (!created) {
    if (!(yield* lockIsStale(ws, rel, options.staleMs))) return yield* new NotAcquired();

    const breaker = `${rel}.breaker`;
    const claimed = yield* ws.claimFolder(breaker);

    if (!claimed) {
      yield* cleanBreaker(ws, breaker, options.staleMs);

      return yield* new NotAcquired();
    }

    const recreated = yield* Effect.gen(function* () {
      if (!(yield* lockIsStale(ws, rel, options.staleMs))) return false;
      yield* ws.remove(rel).pipe(Effect.ignore);

      return yield* ws.claimFolder(rel);
    }).pipe(Effect.ensuring(ws.remove(breaker).pipe(Effect.ignore)));

    if (!recreated) return yield* new NotAcquired();
  }

  const token = yield* nextToken;
  const heartbeatRel = `${rel}/heartbeat`;
  const metaRel = `${rel}/meta.json`;

  if (!(yield* ws.claimFile(heartbeatRel, ""))) {
    yield* ws.remove(rel).pipe(Effect.ignore);

    return yield* new LockBusy({ path: rel });
  }

  const meta: LockMeta = {
    token,
    pid: process.pid,
    hostname: HOSTNAME,
    createdAt: yield* nowIso,
  };

  const metaJson = yield* Schema.encodeEffect(LockMeta)(meta).pipe(Effect.orDie);

  if (!(yield* ws.claimFile(metaRel, metaJson))) {
    yield* ws.remove(rel).pipe(Effect.ignore);

    return yield* new LockBusy({ path: rel });
  }

  return { rel, token, metaRel };
});

/** Scoped: holds the lock directory `rel` until the scope closes; heartbeats meanwhile. */
export const acquireLock = Effect.fn("fileLock.acquire")(function* (
  rel: string,
  options: LockOptions = {},
): Effect.fn.Return<Lease, LockBusy | WorkspaceError, Workspace | Scope.Scope> {
  const ws = yield* Workspace;

  const resolved: ResolvedOptions = {
    staleMs: options.staleMs ?? DEFAULTS.staleMs,
    timeoutMs: options.timeoutMs ?? DEFAULTS.timeoutMs,
    baseDelayMs: options.baseDelayMs ?? DEFAULTS.baseDelayMs,
    maxDelayMs: options.maxDelayMs ?? DEFAULTS.maxDelayMs,
  };

  const parent = rel.split("/").slice(0, -1).join("/");

  if (parent !== "") yield* ws.safeDirectory(parent);

  const release = (handle: Handle) =>
    readMeta(ws, handle.metaRel).pipe(
      Effect.flatMap((meta) =>
        Option.isSome(meta) && meta.value.token === handle.token
          ? ws.remove(handle.rel).pipe(Effect.ignore)
          : Effect.logWarning(`Not releasing lock ${handle.rel}: another holder owns it`),
      ),
    );

  const handle = yield* Effect.acquireRelease(
    tryAcquire(rel, resolved).pipe(
      Effect.retry({
        while: (error) => Predicate.isTagged(error, "NotAcquired"),
        schedule: retrySchedule(resolved),
      }),
      Effect.catchTag("NotAcquired", () => Effect.fail(new LockBusy({ path: rel }))),
    ),
    release,
  );

  const check = ws.readText(handle.metaRel).pipe(
    Effect.option,
    Effect.flatMap((text) =>
      Option.match(
        Option.flatMap(text, (raw) => decodeMeta(raw)),
        {
          onNone: () => Effect.fail(new LockLost({ path: rel })),
          onSome: (meta) =>
            meta.token === handle.token ? Effect.void : Effect.fail(new LockLost({ path: rel })),
        },
      ),
    ),
  );

  yield* check.pipe(
    Effect.andThen(ws.touch(`${rel}/heartbeat`).pipe(Effect.ignore)),
    Effect.repeat(Schedule.spaced(Math.max(100, Math.floor(resolved.staleMs / 3)))),
    Effect.ignore,
    Effect.forkScoped,
  );

  return { path: rel, check };
});

export const withLock = <A, E, R>(
  rel: string,
  work: (lease: Lease) => Effect.Effect<A, E, R>,
  options?: LockOptions,
): Effect.Effect<A, E | LockBusy | WorkspaceError, R | Workspace> =>
  Effect.scoped(
    Effect.gen(function* () {
      const lease = yield* acquireLock(rel, options);

      return yield* work(lease);
    }),
  );
