import {
  Clock,
  Context,
  type Crypto,
  Deferred,
  Duration,
  Effect,
  FiberMap,
  Layer,
  Option,
  Path,
  Ref,
  Scope,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { COMPOSITION_COMMAND } from "./composition.ts";
import { exportComposition, type ExportPlan } from "./compositionExport.ts";
import { currentRevision, matchesRevision } from "./compositionRevision.ts";
import { liveComposition } from "./compositionStore.ts";
import { CommandFailed, Conflict } from "./errors.ts";
import { fileKey } from "./fileName.ts";
import { getItem, type Item } from "./items.ts";
import { commandOptions, spawnFailure, STOP_GRACE } from "./process.ts";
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
  stopPath,
  waitSaved,
  TICK,
} from "./renderState.ts";
import { renderScenes, sceneProgress, SCENE_PREFIX, type SceneReport } from "./sceneRender.ts";
import { startSequence, type Sequence } from "./scenes.ts";
import { type SceneSpecs } from "./sceneSchema.ts";
import { Workspace } from "./workspace.ts";

export {
  RENDERS_DIR,
  RENDER_STATUSES,
  RenderState,
  readRender,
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

/** The renders this process runs, which go on in the background between tool calls. */
export interface RenderJobs {
  readonly prepare: (id: string, revision: string) => Effect.Effect<void>;
  /** Start the item's render; fails if one is already going, here or in another agent. */
  readonly start: (
    input: RenderInput,
  ) => Effect.Effect<RenderState, CommandFailed | Conflict | ItemErrors>;
  /** The item's render while this process runs it. */
  readonly current: (item: string) => Effect.Effect<Option.Option<RenderState>>;
  /**
   * The item's render once it ends, or where it stands after `timeout`. Without a render here,
   * the latest one saved, from any agent.
   */
  readonly wait: (
    item: string,
    timeout: Duration.Input,
  ) => Effect.Effect<Option.Option<RenderState>, ItemErrors>;
}

/** A render going on here: where it stands, and its end once it comes. */
interface Job {
  readonly state: Ref.Ref<RenderState>;
  readonly done: Deferred.Deferred<RenderState>;
}

type Ended = Pick<RenderState, "status" | "code">;

/** Runs renders for the life of `scope`: closing it kills the ones still going. */
export const makeRenders = Effect.gen(function* () {
  const context = yield* Effect.context<
    Workspace | Crypto.Crypto | ChildProcessSpawner.ChildProcessSpawner
  >();

  const ws = yield* Workspace;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const scope = yield* Scope.Scope;
  const preparing = yield* FiberMap.make<string>();
  const jobs = yield* Ref.make<ReadonlyMap<string, Job>>(new Map());

  const jobOf = (item: string) =>
    Effect.map(Ref.get(jobs), (all) => Option.fromNullishOr(all.get(item)));

  const provide = <A, E>(effect: Effect.Effect<A, E, Workspace>) =>
    Effect.provideService(effect, Workspace, ws);

  /** Run the command to its end, keeping the job and its saved file up to date as it goes. */
  const execute = (
    job: Job,
    absCwd: string,
    source: Item,
    plan: Sequence | undefined,
    composition: ExportPlan | undefined,
  ) =>
    Effect.gen(function* () {
      const { item, command, startedAt } = yield* Ref.get(job.state);
      const dirty = yield* Ref.make(false);
      const pending = yield* Ref.make(Option.none<string>());
      const file = `${RENDERS_DIR}/${fileKey(item)}-${startedAt}.jpg`;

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
        changed
          ? Effect.flatMap(Ref.get(job.state), (state) => provide(writeRender(state)))
          : Effect.void,
      );

      // A save or check that fails only skips a tick; it shouldn't end the render.
      const superseded =
        composition?.background === true
          ? currentRevision(source).pipe(
              Effect.map((doc) => !Option.exists(doc, (d) => d.revision === composition.revision)),
              Effect.provideContext(context),
              Effect.orElseSucceed(() => false),
            )
          : Effect.succeed(false);

      const stopAsked = Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep(TICK);
          yield* Effect.ignore(savePreview);
          yield* Effect.ignore(flush);

          if (
            (yield* superseded) ||
            (yield* ws.exists(stopPath(item)).pipe(Effect.orElseSucceed(() => false)))
          ) {
            return { status: "stopped" } satisfies Ended;
          }
        }
      });

      const run = (env: Readonly<Record<string, string>>, report?: SceneReport) =>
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

            const [, , code] = yield* Effect.all(
              [lines(handle.stdout, report), lines(handle.stderr), handle.exitCode],
              { concurrency: "unbounded" },
            );

            return Number(code);
          }),
        ).pipe(Effect.mapError(spawnFailure(command)));

      const commandExit =
        composition !== undefined
          ? exportComposition(source, composition, onLine).pipe(
              Effect.tap(({ encoded, reused }) =>
                Ref.update(job.state, (state) => ({ ...state, reuse: { encoded, reused } })),
              ),
              Effect.as(0),
              Effect.provideContext(context),
            )
          : plan === undefined
            ? run({})
            : renderScenes(source, plan, run, (index) =>
                Effect.gen(function* () {
                  yield* Ref.update(job.state, (state) => ({
                    ...state,
                    scene: sceneProgress(plan, index),
                    progress: START_PROGRESS,
                  }));
                  yield* Ref.set(dirty, true);
                }),
              ).pipe(Effect.provideContext(context));

      const exit = commandExit.pipe(
        Effect.map((code): Ended => ({ status: code === 0 ? "done" : "failed", code })),
        Effect.catchTag("ExportStopped", () =>
          Effect.succeed({ status: "stopped" } satisfies Ended),
        ),
        Effect.catch((error) =>
          Effect.flatMap(superseded, (changed) =>
            changed ? Effect.succeed({ status: "stopped" } satisfies Ended) : Effect.fail(error),
          ),
        ),
      );

      // Losing the race closes the command's scope, which kills it and what it started.
      return yield* Effect.raceFirst<Ended, CommandFailed, never, Ended, never, never>(
        exit,
        stopAsked,
      ).pipe(
        Effect.ensuring(
          Effect.flatMap(Ref.get(job.state), ({ preview }) =>
            preview === undefined ? Effect.void : Effect.ignore(ws.remove(file)),
          ),
        ),
      );
    });

  /** End the job. A save that fails leaves the file behind, which `start` knows to look past. */
  const finish = (job: Job, ended: Ended) =>
    Effect.gen(function* () {
      const endedAt = yield* Clock.currentTimeMillis;

      const state = yield* Ref.updateAndGet(job.state, (now) => ({
        ...now,
        ...ended,
        endedAt,
        preview: undefined,
      }));

      yield* Effect.ignore(provide(writeRender(state)));

      if (
        state.status === "done" &&
        state.output !== undefined &&
        !state.output.startsWith("review/")
      ) {
        yield* prepareRenderPreview(state.item, state.output).pipe(
          Effect.provideContext(context),
          Effect.forkIn(scope),
        );
      }
    });

  const start: RenderJobs["start"] = (input) =>
    ws.exclusive(
      `render:${input.item}`,
      provide(
        Effect.gen(function* () {
          const { item } = input;
          const source = yield* getItem(item);

          const saved = yield* readRender(item);

          // One marked running by this process but no longer here ended without saving that.
          const elsewhere = Option.exists(
            saved,
            ({ status, owner }) => status === "running" && owner !== process.pid,
          );

          if (Option.isSome(yield* jobOf(item)) || elsewhere) {
            return yield* new Conflict({ message: `${item} is already rendering` });
          }

          if (input.composition?.background !== true) yield* FiberMap.remove(preparing, item);
          const given = input.cwd ?? "";
          const cwd = path.isAbsolute(given) ? ws.rel(given) : given;
          const absCwd = yield* ws.abs(cwd);

          yield* ws.remove(stopPath(item)).pipe(Effect.ignore);

          const plan =
            input.scenes === undefined
              ? undefined
              : yield* startSequence(source, input.scenes, input.output).pipe(
                  Effect.provideContext(context),
                );

          const initial: RenderState = {
            item,
            command: input.command,
            cwd,
            output: input.composition?.output ?? input.output,
            revision: input.composition?.revision,
            background: input.composition?.background,
            label: input.label,
            status: "running",
            first: source.media.length === 0,
            scene: plan === undefined ? undefined : sceneProgress(plan),
            progress: START_PROGRESS,
            startedAt: yield* Clock.currentTimeMillis,
            log: [],
            owner: process.pid,
          };

          yield* writeRender(initial);

          const job: Job = {
            state: yield* Ref.make(initial),
            done: yield* Deferred.make<RenderState>(),
          };

          yield* Ref.update(jobs, (all) => new Map([...all, [item, job]]));

          yield* execute(job, absCwd, source, plan, input.composition).pipe(
            Effect.catch((error) =>
              Effect.as(
                Ref.update(job.state, (state) => ({
                  ...state,
                  log: appendLog(state.log, plainLine(error.message)),
                })),
                { status: "failed", code: undefined } satisfies Ended,
              ),
            ),
            Effect.flatMap((ended) => finish(job, ended)),
            Effect.ensuring(
              Effect.gen(function* () {
                yield* Ref.update(jobs, (all) => new Map([...all].filter(([one]) => one !== item)));
                yield* Deferred.succeed(job.done, yield* Ref.get(job.state));
                yield* ws.remove(stopPath(item)).pipe(Effect.ignore);
              }),
            ),
            Effect.forkIn(scope),
          );

          return initial;
        }),
      ),
    );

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

  const current: RenderJobs["current"] = (item) =>
    Effect.flatMap(
      jobOf(item),
      Option.match({
        onNone: () => Effect.succeedNone,
        onSome: (job) => Effect.asSome(Ref.get(job.state)),
      }),
    );

  const prepare: RenderJobs["prepare"] = (id, revision) =>
    FiberMap.run(
      preparing,
      id,
      Effect.gen(function* () {
        yield* Effect.sleep("2500 millis");
        const source = yield* getItem(id);
        const doc = yield* liveComposition(source);

        if (Option.isNone(doc) || doc.value.published) return;
        const live = doc.value;

        if (!(yield* matchesRevision(source, live, revision))) return;

        if (
          source.doc.feedback.some(
            (f) => f.status === "open" && (f.media === undefined || f.media === live.film.output),
          )
        )
          return;
        const focus = live.changes[0]?.from ?? 0;
        yield* start({
          item: id,
          command: COMPOSITION_COMMAND,
          composition: {
            revision: live.revision,
            focus,
            output: live.film.output,
            background: true,
          },
        });
      }).pipe(Effect.provideContext(context), Effect.ignore),
    ).pipe(Effect.asVoid);

  const renders: RenderJobs = { start, current, wait, prepare };

  return renders;
});

/** The renders this MCP server runs, killed when it shuts down. */
export class Renders extends Context.Service<Renders, RenderJobs>()("cutfac/Renders") {
  static readonly layer = Layer.effect(Renders, makeRenders);
}
