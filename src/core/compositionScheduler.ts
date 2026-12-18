import { Clock, Deferred, Effect, Exit, Option, Ref, Schema, Scope } from "effect";

import { newUuid } from "./crypto.ts";
import { CommandFailed } from "./errors.ts";
import { processAlive } from "./process.ts";
import { Workspace, type WorkspaceService } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

export const CACHE = `${STATE_DIR}/segments`;

export type Priority = "selection" | "export" | "background";

const rank = { selection: 0, export: 1, background: 2 };

const limits = { picture: 2, sound: 1 };

type Lane = keyof typeof limits;

interface Receipt {
  readonly file: string;
  readonly fresh: boolean;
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

const jobs = Ref.makeUnsafe(new Map<string, Task>());

function dispatch(tasks: ReadonlyMap<string, Task>, lane: Lane, now: number) {
  let free = limits[lane];
  const waiting: Task[] = [];

  for (const task of tasks.values()) {
    if (task.lane !== lane) continue;

    if (task.phase === "running") free--;
    else if (task.phase === "waiting" && task.demand.size > 0) waiting.push(task);
  }

  const cost = (task: Task) =>
    Math.min(...Array.from(task.demand.values(), (v) => rank[v])) -
    Math.floor((now - task.enqueued) / 3000);

  waiting.sort((a, b) => cost(a) - cost(b));

  for (const task of waiting) {
    if (free-- <= 0) break;
    task.phase = "running";
    Deferred.doneUnsafe(task.ready, Effect.void);
  }
}

const finish = Effect.fnUntraced(function* (task: Task) {
  const now = yield* Clock.currentTimeMillis;
  yield* Ref.update(jobs, (tasks) => {
    task.phase = "finished";
    dispatch(tasks, task.lane, now);

    return tasks;
  });
});

const subscribe = Effect.fnUntraced(function* (key: string, lane: Lane, priority: Priority) {
  const token = Symbol();
  const now = yield* Clock.currentTimeMillis;

  return yield* Ref.modify(jobs, (tasks) => {
    const previous = tasks.get(key);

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
    tasks.set(key, task);
    dispatch(tasks, lane, now);

    return [{ task, token, owner: previous === undefined }, tasks] as const;
  });
});

const release = Effect.fnUntraced(function* (key: string, task: Task, token: symbol) {
  const last = yield* Ref.modify(jobs, (tasks) => {
    task.demand.delete(token);

    if (task.demand.size > 0) return [false, tasks];
    tasks.delete(key);

    return [true, tasks];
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
  function* (saved: string, file: string) {
    const ws = yield* Workspace;

    if (!(yield* ws.exists(saved))) return false;
    const expected = yield* ws.peekText(yield* ws.regularFile(saved + ".sha256"), 65);
    yield* ws.regularFile(saved);
    yield* ws.copy(saved, file);

    return expected === (yield* ws.digest(file));
  },
  Effect.orElseSucceed(() => false),
);

const run = Effect.fnUntraced(function* <E extends { readonly message: string }, R>(
  task: Task,
  name: string,
  scratch: string,
  encode: (file: string, dir: string) => Effect.Effect<void, E, R>,
) {
  yield* Deferred.await(task.ready);
  const ws = yield* Workspace;
  const saved = `${CACHE}/${name}`;
  const file = `${scratch}/${name}`;
  yield* ws.safeDirectory(scratch);
  const slots = Array.from({ length: limits[task.lane] }, (_, i) => `${task.lane}-${i}`);

  return yield* withClaim(
    ws,
    [name],
    Effect.gen(function* () {
      if (yield* reuse(saved, file)) return { file, fresh: false };
      yield* withClaim(ws, slots, encode(file, scratch));
      const digest = yield* ws.digest(file);
      yield* ws
        .importFile(yield* ws.regularFile(file), saved)
        .pipe(Effect.andThen(ws.writeText(saved + ".sha256", digest)), Effect.ignore);

      return { file, fresh: true };
    }),
  );
});

export const materialize = Effect.fn("composition.materialize")(function* <
  E extends { readonly message: string },
  R,
>(
  name: string,
  dir: string,
  priority: Priority,
  encode: (file: string, dir: string) => Effect.Effect<void, E, R>,
) {
  const ws = yield* Workspace;
  const key = `${ws.root}/${name}`;
  const dest = `${dir}/${name}`;

  if (yield* reuse(`${CACHE}/${name}`, dest)) return false;
  const lane = name.endsWith(".mp4") ? "picture" : "sound";

  const acquire = Effect.gen(function* () {
    const lease = yield* subscribe(key, lane, priority);
    const { task, owner } = lease;

    if (owner) {
      const scratch = `${CACHE}/.encode-${yield* newUuid}`;
      yield* Scope.addFinalizer(task.scope, Effect.ignore(ws.remove(scratch)));
      yield* run(task, name, scratch, encode).pipe(
        Effect.mapError((e) => new CommandFailed({ message: e.message })),
        Effect.onExit((exit) => Effect.andThen(finish(task), Deferred.done(task.result, exit))),
        Effect.exit,
        Effect.forkIn(task.scope),
      );
    }

    return lease;
  });

  return yield* Effect.acquireUseRelease(
    acquire,
    ({ task }) =>
      Effect.gen(function* () {
        const result = yield* Deferred.await(task.result);
        yield* ws.copy(result.file, dest);

        if (!result.fresh || task.counted === true) return false;
        task.counted = true;

        return true;
      }),
    ({ task, token }) => release(key, task, token),
  );
});
