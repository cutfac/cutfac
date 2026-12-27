import {
  Clock,
  Context,
  type Crypto,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  type Path,
  Ref,
  Scope,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { COMPOSITION_COMMAND } from "./composition.ts";
import { exportComposition, type ExportPlan } from "./compositionExport.ts";
import type { CommandFailed, Conflict, CutfacError } from "./errors.ts";
import { fileKey } from "./fileName.ts";
import type { getItem } from "./items.ts";
import { commandOptions, spawnFailure, STOP_GRACE } from "./process.ts";
import { completed, type Ended, exported } from "./renderCommit.ts";
import { type FilmControl, type Job, prepareJob } from "./renderJob.ts";
import { prepareRenderPreview } from "./renderPreview.ts";
import {
  appendLog,
  previewJpeg,
  MAX_PREVIEW_BYTES,
  plainLine,
  PREVIEW_PREFIX,
  readProgress,
  START_PROGRESS,
} from "./renderProgress.ts";
import {
  RENDERS_DIR,
  RenderState,
  readRender,
  writeRender,
  waitSaved,
  TICK,
} from "./renderState.ts";
import { renderScenes, sceneProgress, SCENE_PREFIX, type SceneReport } from "./sceneRender.ts";
import { type SceneSpecs } from "./sceneSchema.ts";
import { Workspace } from "./workspace.ts";

export {
  RENDERS_DIR,
  RENDER_STATUSES,
  RenderState,
  readRender,
  renderStatePath,
  requestStop,
  runningRenders,
} from "./renderState.ts";

export interface RenderInput {
  readonly item: string;
  readonly composition?: ExportPlan | undefined;
  readonly scenes?: SceneSpecs | undefined;
  readonly command: string;
  /** The folder to run in, relative to the workspace root or absolute inside it. */
  readonly cwd?: string | undefined;
  readonly output?: string | undefined;
  readonly label?: string | undefined;
}

type ItemErrors = Effect.Error<ReturnType<typeof getItem>>;

type StartError = CommandFailed | Conflict | ItemErrors;

interface FilmInput {
  readonly item: string;
  readonly composition: ExportPlan;
  readonly label?: string | undefined;
}

/** The renders this process runs, which go on in the background between tool calls. */
export interface RenderJobs {
  /** Start the item's render; fails if one is already going, here or in another agent. */
  readonly start: (input: RenderInput) => Effect.Effect<RenderState, StartError>;
  /**
   * Run the render while `guard` holds, resolving with how it ended. Interrupting it stops the
   * render unless its output was already published.
   */
  readonly runOwned: (
    input: RenderInput,
    guard: Effect.Effect<void, Conflict>,
    progress: (state: RenderState) => Effect.Effect<void>,
  ) => Effect.Effect<RenderState, CutfacError>;
  readonly runFilm: (
    input: FilmInput,
    guard: Effect.Effect<void, Conflict>,
    progress: (state: RenderState) => Effect.Effect<void>,
  ) => Effect.Effect<RenderState, CutfacError>;
  /** The running render, including one owned by another process. */
  readonly current: (item: string) => Effect.Effect<Option.Option<RenderState>, ItemErrors>;
  /**
   * The item's render once it ends, or where it stands after `timeout`. Without a render here,
   * the latest one saved, from any agent.
   */
  readonly wait: (
    item: string,
    timeout: Duration.Input,
  ) => Effect.Effect<Option.Option<RenderState>, ItemErrors>;
}

/** Runs renders for the life of `scope`: closing it kills the ones still going. */
export const makeRenders = Effect.gen(function* () {
  const context = yield* Effect.context<
    Workspace | Crypto.Crypto | ChildProcessSpawner.ChildProcessSpawner | Path.Path
  >();

  const ws = yield* Workspace;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scope = yield* Scope.Scope;
  const jobs = yield* Ref.make<ReadonlyMap<string, Job>>(new Map());

  const jobOf = (item: string) =>
    Effect.map(Ref.get(jobs), (all) => Option.fromNullishOr(all.get(item)));

  const provide = <A, E>(effect: Effect.Effect<A, E, Workspace>) =>
    Effect.provideService(effect, Workspace, ws);

  /** Run the command to its end, keeping the job and its saved file up to date as it goes. */
  const execute = Effect.fn("render.execute")(function* (job: Job, composition?: ExportPlan) {
    const { initial, source, absCwd, plan, control } = job;
    const { item, command, jobId } = initial;
    const dirty = yield* Ref.make(false);
    const pending = yield* Ref.make(Option.none<string>());
    const file = `${RENDERS_DIR}/${fileKey(item)}-${jobId}.jpg`;

    const onLine = (raw: string) => {
      if (raw.startsWith(PREVIEW_PREFIX)) {
        return raw.length <= PREVIEW_PREFIX.length + Math.ceil(MAX_PREVIEW_BYTES / 3) * 4
          ? Ref.set(pending, Option.some(raw.slice(PREVIEW_PREFIX.length)))
          : Effect.void;
      }

      const line = plainLine(raw);

      return Effect.andThen(
        Ref.update(job.state, (state) => ({
          ...state,
          progress: readProgress(state.progress, line),
          log: appendLog(state.log, line),
        })),
        Ref.set(dirty, true),
      );
    };

    const lines = <E>(stream: Stream.Stream<Uint8Array, E>, report?: SceneReport) =>
      stream.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) =>
          report !== undefined && line.startsWith(SCENE_PREFIX)
            ? report(line.trimEnd())
            : onLine(line),
        ),
      );

    // Only the latest frame survives until the next save. Never block the output pipes on disk.
    const savePreview = Effect.gen(function* () {
      if (Option.isNone(yield* Ref.get(pending))) return;
      const now = yield* Clock.currentTimeMillis;
      const { preview } = yield* Ref.get(job.state);

      if (preview !== undefined && now - preview.version < 1000) return;
      const bytes = Option.flatMap(yield* Ref.getAndSet(pending, Option.none()), previewJpeg);

      if (Option.isNone(bytes)) return;
      yield* ws.writeBytes(file, bytes.value);
      yield* Ref.update(job.state, (state) => ({ ...state, preview: { file, version: now } }));
      yield* Ref.set(dirty, true);
    });

    const flush = Effect.flatMap(Ref.getAndSet(dirty, false), (changed) =>
      changed ? Effect.flatMap(Ref.get(job.state), job.save) : Effect.void,
    );

    const updates = Effect.forever(
      Effect.gen(function* () {
        yield* Effect.sleep(TICK);

        if (Option.isSome(yield* Ref.get(job.committed))) return;
        yield* Effect.ignore(Effect.uninterruptible(savePreview));
        yield* Effect.ignore(flush);

        if (control !== undefined) yield* control.progress(yield* Ref.get(job.state));
      }),
    );

    const watchdog = Effect.forever(Effect.andThen(Effect.sleep(TICK), job.check));

    // A descendant can keep the output open after the shell exits. The command ends, and an owned
    // render commits, only once both pipes are drained; the scope then signals its process group.
    const run = (
      env: Readonly<Record<string, string>>,
      report?: SceneReport,
      ended: (code: number) => Effect.Effect<void> = () => Effect.void,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(
            ChildProcess.make(command, [], {
              ...commandOptions({
                cwd: absCwd,
                env: { FORCE_COLOR: "0", CUTFAC_PREVIEW: "1", ...env },
              }),
              shell: true,
              forceKillAfter: STOP_GRACE,
            }),
          );

          const outcome = Effect.all(
            [lines(handle.stdout, report), lines(handle.stderr), handle.exitCode],
            { concurrency: "unbounded" },
          );

          return yield* Effect.uninterruptibleMask((restore) =>
            restore(outcome).pipe(
              Effect.map(([, , code]) => Number(code)),
              Effect.tap((code) => ended(code)),
            ),
          );
        }),
      ).pipe(Effect.mapError(spawnFailure(command)));

    const owned = control !== undefined;

    const commandExit =
      composition !== undefined
        ? exportComposition(source, composition, onLine, {
            check: job.check,
            receipt: owned,
            commit: (outcome) => job.commit(exported(outcome)),
          }).pipe(Effect.map(exported))
        : (plan === undefined
            ? run({}, undefined, (code) => (owned ? job.commit(completed(code)) : Effect.void))
            : renderScenes(
                source,
                plan,
                run,
                (index) =>
                  Effect.gen(function* () {
                    yield* Ref.update(job.state, (state) => ({
                      ...state,
                      scene: sceneProgress(plan, index),
                      progress: START_PROGRESS,
                    }));
                    yield* Ref.set(dirty, true);
                  }),
                owned
                  ? { check: job.check, committed: job.commit(completed(0)), warn: onLine }
                  : undefined,
              )
          ).pipe(Effect.map(completed));

    const runJob = Effect.gen(function* () {
      if (control !== undefined) yield* control.progress(initial);
      yield* job.check;
      const result = yield* Effect.raceFirst(commandExit, updates);

      if (control !== undefined) yield* job.check;

      return result;
    });

    // Neither a slow encoder nor a blocked progress consumer can suppress cancellation.
    return yield* Effect.raceFirst(runJob, watchdog).pipe(
      Effect.catchTag("ExportStopped", () => Effect.succeed({ status: "stopped" } satisfies Ended)),
      Effect.ensuring(
        Effect.flatMap(Ref.get(job.state), ({ preview }) =>
          preview === undefined ? Effect.void : Effect.ignore(ws.remove(file)),
        ),
      ),
    );
  });

  const finish = Effect.fn("render.complete")(function* (
    job: Job,
    exit: Exit.Exit<Ended, StartError>,
  ) {
    const state = yield* job.finish(exit);

    if (
      state.status === "done" &&
      state.output !== undefined &&
      !state.output.startsWith("review/") &&
      !state.output.startsWith("history/")
    ) {
      yield* prepareRenderPreview(state.item, state.output).pipe(
        Effect.provideContext(context),
        Effect.forkIn(scope),
      );
    }
  });

  const current: RenderJobs["current"] = (item) =>
    Effect.flatMap(
      jobOf(item),
      Option.match({
        onSome: (job) => Effect.asSome(Ref.get(job.state)),
        onNone: () =>
          provide(readRender(item)).pipe(
            Effect.map(Option.filter(({ status }) => status === "running")),
          ),
      }),
    );

  const submit = Effect.fn("render.submit")(function* (input: RenderInput, control?: FilmControl) {
    const ready = yield* Deferred.make<Job, StartError>();
    const { item } = input;

    const worker = Effect.gen(function* () {
      const job = yield* prepareJob(input, control);

      yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* writeRender(job.initial);
          yield* Ref.update(jobs, (all) => new Map(all).set(item, job));
          yield* Deferred.succeed(ready, job);
          yield* restore(execute(job, input.composition)).pipe(
            Effect.onExit((exit) => finish(job, exit)),
          );
        }),
      );
    }).pipe(
      Effect.scoped,
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          if (Exit.isFailure(exit) && (yield* Deferred.failCause(ready, exit.cause))) return;
          const job = yield* Deferred.await(ready);

          // Resolve waiters only after the lease, stop marker and progress writer are retired.
          yield* Ref.update(jobs, (all) => {
            if (all.get(item) !== job) return all;
            const next = new Map(all);
            next.delete(item);

            return next;
          });
          yield* Deferred.succeed(job.done, yield* Ref.get(job.state));
        }),
      ),
      Effect.provideContext(context),
    );

    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const fiber = yield* Effect.forkIn(worker, scope, { startImmediately: true });

        const result = Effect.flatMap(Deferred.await(ready), (job) =>
          control === undefined ? Effect.succeed(job.initial) : Deferred.await(job.done),
        );

        return yield* restore(result).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber)));
      }),
    );
  });

  const start: RenderJobs["start"] = (input) => submit(input);

  const runOwned: RenderJobs["runOwned"] = (input, guard, progress) =>
    submit(input, { guard, progress });

  const runFilm: RenderJobs["runFilm"] = ({ item, composition, label }, guard, progress) =>
    runOwned({ item, composition, label, command: COMPOSITION_COMMAND }, guard, progress);

  const wait: RenderJobs["wait"] = (item, timeout) =>
    Effect.flatMap(
      jobOf(item),
      Option.match({
        onNone: () => provide(waitSaved(item, timeout)),
        onSome: (job) =>
          Deferred.await(job.done).pipe(
            Effect.timeoutOption(timeout),
            Effect.andThen(Ref.get(job.state)),
            Effect.asSome,
          ),
      }),
    );

  const renders: RenderJobs = { start, runOwned, runFilm, current, wait };

  return renders;
});

/** The renders this MCP server runs, killed when it shuts down. */
export class Renders extends Context.Service<Renders, RenderJobs>()("cutfac/Renders") {
  static readonly layer = Layer.effect(Renders, makeRenders);
}
