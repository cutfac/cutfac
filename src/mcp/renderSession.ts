import {
  Context,
  type Crypto,
  Deferred,
  Effect,
  Exit,
  Fiber,
  type FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Ref,
  Scope,
} from "effect";

import { CommandFailed, Conflict, type CutfacError } from "../core/errors.ts";
import { getItem } from "../core/items.ts";
import { type RenderInput, Renders, type RenderState } from "../core/render.ts";
import { TICK } from "../core/renderState.ts";
import { runIsLive } from "../core/runOwnership.ts";
import { Workspace } from "../core/workspace.ts";
import { RenderStdio } from "./renderStdio.ts";
import { McpRun } from "./runGuard.ts";

export const changedJob = () =>
  new Conflict({
    message:
      "This render or its output changed. Do not use it as a result. Call compose for the latest revision before rendering again.",
  });

export const sameJob = (a: RenderState, b: RenderState) =>
  a.item === b.item &&
  a.jobId === b.jobId &&
  a.command === b.command &&
  a.revision === b.revision &&
  a.output === b.output &&
  a.label === b.label &&
  a.startedAt === b.startedAt &&
  a.owner === b.owner;

export const disconnected = () =>
  new CommandFailed({ message: "The MCP client disconnected. Do not assume the render finished." });

const cancelled = () =>
  new CommandFailed({ message: "The render was cancelled. Ask before retrying." });

const WAIT = "40 seconds";

const makeSession = Effect.gen(function* () {
  const services = yield* Effect.context<
    Workspace | Crypto.Crypto | Path.Path | FileSystem.FileSystem
  >();

  const { closed } = yield* RenderStdio;
  const { token } = yield* McpRun;
  const owner = Option.getOrUndefined(token);
  const retired = yield* Deferred.make<never, CommandFailed>();
  yield* Effect.addFinalizer(() => Deferred.fail(retired, cancelled()));

  const disconnect = Deferred.await(closed).pipe(
    Effect.andThen(Effect.fail(disconnected())),
    Effect.raceFirst(Deferred.await(retired)),
  );

  /** Fails unless this session may still render the item; returns its board run's host. */
  const check = Effect.fn("mcp.render.checkOwner")(function* (id: string, host?: number) {
    if (yield* Deferred.isDone(closed)) return yield* disconnected();

    if (yield* Deferred.isDone(retired)) return yield* cancelled();

    const source = yield* getItem(id);
    const request = source.doc.feedback.find((f) => f.id === owner?.request);

    for (const entry of source.doc.feedback) {
      if (entry !== request && (yield* runIsLive(entry.run)))
        return yield* new Conflict({
          message: "Another board run owns this item. Leave the request to that run.",
        });
    }

    if (owner === undefined) return undefined;
    const run = request?.run;

    if (
      owner.item !== id ||
      run === undefined ||
      run.id !== owner.run ||
      (host !== undefined && run.host !== host) ||
      run.owned !== true ||
      run.finishedAt !== undefined ||
      run.interrupted === true ||
      request?.waiting !== undefined ||
      !(yield* runIsLive(run))
    )
      return yield* new Conflict({
        message:
          "This board run has stopped, expired or does not own this item. Stop working on this request; do not retry from this run.",
      });

    return run.host;
  }, Effect.provideContext(services));

  const guard = (id: string, host: number | undefined) =>
    check(id, host).pipe(
      Effect.asVoid,
      Effect.mapError((error) =>
        Predicate.isTagged(error, "Conflict") ? error : new Conflict({ message: error.message }),
      ),
    );

  return { owner, disconnect, check, guard };
});

/** Who this MCP session renders for, and whether it still may. */
export class RenderSession extends Context.Service<
  RenderSession,
  Effect.Success<typeof makeSession>
>()("cutfac/mcp/RenderSession") {
  static readonly layer = Layer.effect(RenderSession, makeSession);
}

export interface LocalJob {
  readonly wait: Effect.Effect<RenderState, CutfacError>;
  readonly cancel: Effect.Effect<void>;
  readonly settled: Effect.Effect<boolean>;
  readonly verify: Effect.Effect<void, Conflict>;
}

const makeLocal = Effect.gen(function* () {
  const ws = yield* Workspace;
  const path = yield* Path.Path;
  const scope = yield* Scope.Scope;
  const local = yield* Renders;
  const session = yield* RenderSession;

  const runs = (state: RenderState, input: RenderInput) => {
    const given = input.cwd ?? "";

    return (
      state.item === input.item &&
      state.command === input.command &&
      state.label === input.label &&
      state.revision === input.composition?.revision &&
      state.output === (input.composition?.output ?? input.output) &&
      state.cwd === (path.isAbsolute(given) ? ws.rel(given) : given) &&
      // A saved render keeps only its scene progress, never the specs it was asked for.
      state.scene === undefined &&
      input.scenes === undefined
    );
  };

  // Someone else's render: follow it, never stop it. Only a waiting call watches the run.
  const join = (initial: RenderState, verify: Effect.Effect<void, Conflict>): LocalJob => ({
    wait: Effect.raceAllFirst([
      Effect.gen(function* () {
        yield* verify;
        const state = yield* local.wait(initial.item, WAIT);

        if (Option.isNone(state) || !sameJob(initial, state.value)) return yield* changedJob();

        return state.value;
      }),
      session.disconnect,
      Effect.forever(Effect.andThen(Effect.sleep(TICK), verify)),
    ]),
    cancel: Effect.void,
    settled: local.current(initial.item).pipe(
      Effect.map((state) => !Option.exists(state, (now) => sameJob(initial, now))),
      Effect.orElseSucceed(() => true),
    ),
    verify,
  });

  const own = Effect.fnUntraced(function* (
    input: RenderInput,
    verify: Effect.Effect<void, Conflict>,
  ) {
    const latest = yield* Ref.make(Option.none<RenderState>());
    const started = yield* Deferred.make<RenderState>();
    const result = yield* Deferred.make<RenderState, CutfacError>();

    const progress = (state: RenderState) =>
      Effect.andThen(Ref.set(latest, Option.some(state)), Deferred.succeed(started, state));

    // RPC drains open calls on EOF, so the render must stop before that drain, not after.
    const fiber = yield* local
      .runOwned(input, verify, progress)
      .pipe(
        Effect.raceFirst(session.disconnect),
        Deferred.into(result),
        Effect.forkIn(scope, { startImmediately: true }),
      );

    const initial = yield* Deferred.await(started).pipe(Effect.raceFirst(Deferred.await(result)));

    const wait = Effect.gen(function* () {
      yield* verify;
      const finished = yield* Deferred.await(result).pipe(Effect.exit, Effect.timeoutOption(WAIT));

      if (Option.isNone(finished)) return Option.getOrElse(yield* Ref.get(latest), () => initial);

      if (Exit.hasInterrupts(finished.value)) return yield* cancelled();
      const state = yield* finished.value;

      if (!sameJob(initial, state)) return yield* changedJob();

      return state;
    });

    return {
      wait,
      cancel: Fiber.interrupt(fiber),
      settled: Deferred.isDone(result),
      verify,
    } satisfies LocalJob;
  });

  const start = Effect.fn("mcp.render.startLocal")(function* (
    input: RenderInput,
    host: number | undefined,
  ) {
    const verify = session.guard(input.item, host);
    const active = yield* local.current(input.item);

    if (Option.isNone(active)) return yield* own(input, verify);

    if (!runs(active.value, input))
      return yield* new Conflict({
        message: "Another render is running. Wait for it to finish on the board.",
      });

    return join(active.value, verify);
  });

  return { start };
});

/** The local renders this session starts: they end with its calls, its run or itself. */
export class LocalRenders extends Context.Service<LocalRenders, Effect.Success<typeof makeLocal>>()(
  "cutfac/mcp/LocalRenders",
) {
  static readonly layer = Layer.effect(LocalRenders, makeLocal);
}
