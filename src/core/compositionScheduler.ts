import { availableParallelism } from "node:os";

import { Clock, Deferred, Effect, Exit, Option, Ref, Schema, Scope } from "effect";
import type { ChildProcessSpawner } from "effect/process";

import { retainTemporaryPins } from "./compositionRevision.ts";
import { newUuid } from "./crypto.ts";
import { CommandFailed } from "./errors.ts";
import { processAlive } from "./process.ts";
import { Workspace, type WorkspaceService } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

export const CACHE = `${STATE_DIR}/segments`;

export type Priority = "selection" | "export";

const rank = { selection: 0, export: 1 };

export function schedulerLimits(cores: number) {
  const safe = Number.isFinite(cores) ? cores : 1;

  return {
    picture: Math.max(2, Math.min(6, Math.floor(safe / 3))),
    sound: Math.max(1, Math.min(2, Math.floor(safe / 4))),
    gpu: 1,
  };
}

export const limits = schedulerLimits(availableParallelism());

type Lane = keyof typeof limits;

type Encode<E, R> = (file: string, dir: string) => Effect.Effect<void, E, R>;

type Inspect<R> = (file: string) => Effect.Effect<string, CommandFailed, R>;

interface Receipt {
  readonly file: string;
  readonly fresh: boolean;
  readonly format: string;
}

interface Task {
  readonly scope: Scope.Closeable;
  readonly ready: Deferred.Deferred<void>;
  readonly result: Deferred.Deferred<Receipt, CommandFailed>;
  readonly lane: Lane;
  readonly demand: Map<symbol, Priority>;
  readonly enqueued: number;
  counted?: boolean;
  phase: "waiting" | "running" | "finished";
}

interface Queue {
  readonly tasks: Map<string, Task>;
  readonly running: Record<Lane, number>;
}

const jobs = Ref.makeUnsafe<Queue>({
  tasks: new Map(),
  running: { picture: 0, sound: 0, gpu: 0 },
});

function dispatch(queue: Queue, lane: Lane, now: number) {
  let free = limits[lane] - queue.running[lane];

  if (free <= 0) return;
  const waiting: Task[] = [];

  for (const task of queue.tasks.values()) {
    if (task.lane === lane && task.phase === "waiting") waiting.push(task);
  }

  const cost = (task: Task) =>
    Math.min(...Array.from(task.demand.values(), (v) => rank[v])) -
    Math.floor((now - task.enqueued) / 3000);

  waiting.sort((a, b) => cost(a) - cost(b));

  for (const task of waiting) {
    if (free-- <= 0) break;
    queue.running[lane]++;
    task.phase = "running";
    Deferred.doneUnsafe(task.ready, Effect.void);
  }
}

const finish = Effect.fnUntraced(function* (task: Task) {
  const now = yield* Clock.currentTimeMillis;
  yield* Ref.update(jobs, (queue) => {
    if (task.phase === "running") queue.running[task.lane]--;
    task.phase = "finished";
    dispatch(queue, task.lane, now);

    return queue;
  });
});

const subscribe = Effect.fnUntraced(function* (key: string, lane: Lane, priority: Priority) {
  const token = Symbol();
  const now = yield* Clock.currentTimeMillis;

  return yield* Ref.modify(jobs, (queue) => {
    const previous = queue.tasks.get(key);

    const task: Task = previous ?? {
      scope: Scope.makeUnsafe(),
      ready: Deferred.makeUnsafe(),
      result: Deferred.makeUnsafe(),
      lane,
      demand: new Map(),
      enqueued: now,
      phase: "waiting",
    };

    task.demand.set(token, priority);
    queue.tasks.set(key, task);
    dispatch(queue, lane, now);

    return [{ task, token, owner: previous === undefined }, queue] as const;
  });
});

const release = Effect.fnUntraced(function* (key: string, task: Task, token: symbol) {
  const last = yield* Ref.modify(jobs, (queue) => {
    task.demand.delete(token);

    if (task.demand.size > 0) return [false, queue];
    // Stop accepting subscribers now, but keep the lane occupied until the encoder retires.
    queue.tasks.delete(key);

    return [true, queue];
  });

  if (last) yield* Scope.close(task.scope, Exit.void);
});

const pid = Schema.decodeOption(
  Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
);

// A separate MCP process can be encoding in the same workspace.
const claim = Effect.fnUntraced(function* (ws: WorkspaceService, files: readonly string[]) {
  for (const file of files) {
    if (yield* ws.claimFile(file, String(process.pid))) return Option.some(file);
    yield* Effect.ignore(
      Effect.gen(function* () {
        const stamp = yield* ws.identity(file);
        const who = pid(yield* ws.peekText(yield* ws.regularFile(file), 32));

        const abandoned = Option.isSome(who)
          ? !(yield* processAlive(who.value))
          : (yield* Clock.currentTimeMillis) - (yield* ws.stat(file)).mtime > 30000;

        if (abandoned && (yield* ws.identity(file)) === stamp) yield* ws.remove(file);
      }),
    );
  }

  return Option.none<string>();
});

function withClaim<A, E, R>(
  ws: WorkspaceService,
  names: readonly string[],
  work: Effect.Effect<A, E, R>,
) {
  const files = names.map((n) => `${CACHE}/.${n}.lock`);

  return Effect.gen(function* () {
    while (true) {
      const attempt = yield* Effect.acquireUseRelease(
        claim(ws, files),
        (acquired) => (Option.isNone(acquired) ? Effect.succeedNone : Effect.asSome(work)),
        (acquired) =>
          Option.isSome(acquired) ? Effect.ignore(ws.remove(acquired.value)) : Effect.void,
      );

      if (Option.isSome(attempt)) return attempt.value;
      yield* Effect.sleep("16 millis");
    }
  });
}

const reuse = Effect.fnUntraced(
  function* <R>(saved: string, file: string, inspect: Inspect<R>) {
    const ws = yield* Workspace;

    if (!(yield* ws.exists(saved))) return Option.none<string>();
    const expected = yield* ws.peekText(yield* ws.regularFile(saved + ".sha256"), 65);

    return yield* Effect.acquireUseRelease(
      ws.importFile(yield* ws.regularFile(saved), file),
      () =>
        Effect.flatMap(ws.digest(file), (digest) =>
          digest === expected ? Effect.asSome(inspect(file)) : Effect.succeedNone,
        ),
      (_, exit) =>
        Exit.isSuccess(exit) && Option.isSome(exit.value)
          ? Effect.void
          : Effect.ignore(ws.remove(file)),
    );
  },
  Effect.orElseSucceed(Option.none<string>),
);

const run = Effect.fnUntraced(function* <E extends { readonly message: string }, R, I>(
  task: Task,
  name: string,
  encode: Encode<E, R>,
  inspect: Inspect<I>,
  refresh: boolean,
) {
  yield* Deferred.await(task.ready);
  const ws = yield* Workspace;
  const scratch = `${CACHE}/.encode-${yield* newUuid}`;
  const saved = `${CACHE}/${name}`;
  const file = `${scratch}/${name}`;
  yield* Effect.acquireRelease(ws.safeDirectory(scratch), () => Effect.ignore(ws.remove(scratch)));
  const slots = Array.from({ length: limits[task.lane] }, (_, i) => `${task.lane}-${i}`);

  return yield* withClaim(
    ws,
    [name],
    Effect.gen(function* () {
      if (!refresh) {
        const hit = yield* reuse(saved, file, inspect);

        if (Option.isSome(hit)) return { file, fresh: false, format: hit.value };
      }

      yield* withClaim(ws, slots, Effect.scoped(Effect.suspend(() => encode(file, scratch))));
      const digest = yield* ws.digest(file);
      const format = yield* inspect(file);
      yield* ws
        .importFile(yield* ws.regularFile(file), saved)
        .pipe(Effect.andThen(ws.writeText(saved + ".sha256", digest)), Effect.ignore);

      return { file, fresh: true, format };
    }),
  );
});

const schedule = Effect.fnUntraced(function* <E extends { readonly message: string }, R, I>(
  name: string,
  dir: string,
  priority: Priority,
  encode: Encode<E, R>,
  lane: Lane,
  inspect: Inspect<I>,
  refresh = false,
) {
  const ws = yield* Workspace;
  const key = `${lane}:${refresh ? "refresh" : "reuse"}:${ws.root}/${name}`;
  const dest = `${dir}/${name}`;

  if (!refresh && !(yield* Ref.get(jobs)).tasks.has(key)) {
    const hit = yield* reuse(`${CACHE}/${name}`, dest, inspect);

    if (Option.isSome(hit)) return { fresh: false, format: hit.value };
  }

  const acquire = Effect.gen(function* () {
    const lease = yield* subscribe(key, lane, priority);
    const { task, owner } = lease;

    if (owner) {
      yield* retainTemporaryPins(task.scope);
      const files = yield* Scope.fork(task.scope);
      yield* run(task, name, encode, inspect, refresh).pipe(
        Scope.provide(files),
        Effect.mapError((e) => new CommandFailed({ message: e.message })),
        Effect.onExit((exit) => Effect.andThen(finish(task), Deferred.done(task.result, exit))),
        Effect.exit,
        Effect.forkIn(task.scope, { startImmediately: true }),
      );
    }

    return lease;
  });

  return yield* Effect.acquireUseRelease(
    acquire,
    ({ task }) =>
      Effect.gen(function* () {
        const result = yield* Deferred.await(task.result);
        yield* ws.importFile(yield* ws.regularFile(result.file), dest);

        const fresh = result.fresh && task.counted !== true;
        task.counted = true;

        return { fresh, format: result.format };
      }),
    ({ task, token }) => release(key, task, token),
  );
});

export const materialize = Effect.fn("composition.materialize")(function* <
  E extends { readonly message: string },
  R,
>(name: string, dir: string, priority: Priority, encode: Encode<E, R>) {
  const lane = name.endsWith(".mp4") ? "picture" : "sound";
  const result = yield* schedule(name, dir, priority, encode, lane, () => Effect.succeed(lane));

  return result.fresh;
});

export const materializeGpu = Effect.fn("composition.materializeGpu")(function* <
  E extends { readonly message: string },
  R,
>(
  name: string,
  dir: string,
  priority: Priority,
  encode: Encode<E, R>,
  inspect: Inspect<Workspace | ChildProcessSpawner.ChildProcessSpawner>,
  refresh = false,
) {
  return yield* schedule(name, dir, priority, encode, "gpu", inspect, refresh);
});
