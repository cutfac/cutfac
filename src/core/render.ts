import {
  Clock,
  Context,
  type Crypto,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Path,
  Predicate,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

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
  RenderPreview,
  RenderProgress,
  START_PROGRESS,
} from "./renderProgress.ts";
import { renderScenes, sceneProgress, SCENE_PREFIX, type SceneReport } from "./sceneRender.ts";
import { startSequence, type Sequence } from "./scenes.ts";
import { SceneProgress, type SceneSpecs } from "./sceneSchema.ts";
import { Workspace } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

/**
 * Where renders report how far they are. The agent's MCP server runs them and the board reads
 * them, two processes apart, so it goes through files. A dot folder keeps the file watcher, which
 * reloads the board, from firing on every progress write.
 */
export const RENDERS_DIR = `${STATE_DIR}/renders`;

const statePath = (item: string) => `${RENDERS_DIR}/${fileKey(item)}.json`;

/** Left by the board to ask the process running the render to stop it. */
const stopPath = (item: string) => `${RENDERS_DIR}/${fileKey(item)}.stop`;

export const RENDER_STATUSES = ["running", "done", "failed", "stopped"] as const;

export const RenderState = Schema.Struct({
  item: Schema.String,
  command: Schema.String,
  /** Workspace-relative folder the command runs in; empty for the root. */
  cwd: Schema.String,
  /** The media file it writes, workspace-relative, when the agent said. */
  output: Schema.optional(Schema.String),
  /** Which version it makes, such as `v2`, when it is one of several. */
  label: Schema.optional(Schema.String),
  status: Schema.Literals(RENDER_STATUSES),
  /** No playable media when the command started. Its new output may still be incomplete. */
  first: Schema.optional(Schema.Boolean),
  scene: Schema.optional(SceneProgress),
  preview: Schema.optional(RenderPreview),
  progress: RenderProgress,
  /** Epoch milliseconds. */
  startedAt: Schema.Finite,
  endedAt: Schema.optional(Schema.Finite),
  code: Schema.optional(Schema.Finite),
  /** The last lines it printed, a progress line kept once. */
  log: Schema.Array(Schema.String),
  /** The process running it, to tell a render cut off with its agent from one going on. */
  owner: Schema.Finite,
});

export type RenderState = typeof RenderState.Type;

const RenderJson = Schema.fromJsonString(RenderState, { space: 2 });

const decodeState = Schema.decodeUnknownOption(RenderJson);

/** Whether process `pid` is still there. Signal 0 checks without sending anything. */
const alive = (pid: number) =>
  Effect.try(() => process.kill(pid, 0)).pipe(
    Effect.match({
      onSuccess: () => true,
      // Someone else's process is still a live one.
      onFailure: ({ cause }) =>
        cause instanceof Error && Predicate.hasProperty(cause, "code") && cause.code === "EPERM",
    }),
  );

/**
 * The item's latest render, if it had one. A render still marked running whose process is gone
 * was cut off, when its agent quit say, so it reads as stopped, ended at its last save.
 */
export const readRender = (item: string) => readRenderAt(statePath(item));

const readRenderAt = Effect.fn("render.readRenderAt")(function* (path: string) {
  const ws = yield* Workspace;

  if (!(yield* ws.exists(path))) return Option.none<RenderState>();

  const state = decodeState(yield* ws.readText(path));

  if (
    Option.isSome(state) &&
    state.value.status === "running" &&
    !(yield* alive(state.value.owner))
  ) {
    const { mtime } = yield* ws.stat(path);

    return Option.some<RenderState>({
      ...state.value,
      status: "stopped",
      endedAt: mtime,
      preview: undefined,
    });
  }

  return state;
});

const isRunning = (state: Option.Option<RenderState>) =>
  Option.isSome(state) && state.value.status === "running";

/** The items whose render is going on now, sorted. */
export const runningRenders = Effect.fn("render.runningRenders")(function* () {
  const ws = yield* Workspace;
  const files = (yield* ws.list(RENDERS_DIR)).filter((entry) => entry.name.endsWith(".json"));

  const states = yield* Effect.forEach(files, (entry) =>
    readRenderAt(`${RENDERS_DIR}/${entry.name}`),
  );

  return states.flatMap((state) =>
    isRunning(state) ? Option.toArray(Option.map(state, ({ item }) => item)) : [],
  );
});

const writeRender = Effect.fn("render.writeRender")(function* (state: RenderState) {
  const ws = yield* Workspace;
  const text = yield* Schema.encodeEffect(RenderJson)(state).pipe(Effect.orDie);

  yield* ws.writeText(statePath(state.item), text);
});

/** Ask the process running the item's render to stop it; it checks twice a second. */
export const requestStop = Effect.fn("render.requestStop")(function* (item: string) {
  const ws = yield* Workspace;

  if (!isRunning(yield* readRender(item))) return;

  yield* ws.writeText(stopPath(item), "");
});

/** How often a running render saves how far it is and checks whether it was asked to stop. */
const TICK = Duration.millis(500);

/** Wait on a render another process runs by reading what it saves, until it ends. */
const waitSaved = (item: string, timeout: Duration.Input) =>
  Effect.gen(function* () {
    while (true) {
      const state = yield* readRender(item);

      if (!isRunning(state)) return state;

      yield* Effect.sleep(TICK);
    }
  }).pipe(
    Effect.timeoutOption(timeout),
    Effect.flatMap(Option.match({ onNone: () => readRender(item), onSome: Effect.succeed })),
  );

export interface RenderInput {
  readonly item: string;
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
  const jobs = yield* Ref.make<ReadonlyMap<string, Job>>(new Map());

  const jobOf = (item: string) =>
    Effect.map(Ref.get(jobs), (all) => Option.fromNullishOr(all.get(item)));

  const provide = <A, E>(effect: Effect.Effect<A, E, Workspace>) =>
    Effect.provideService(effect, Workspace, ws);

  /** Run the command to its end, keeping the job and its saved file up to date as it goes. */
  const execute = (job: Job, absCwd: string, source: Item, plan: Sequence | undefined) =>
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
      const stopAsked = Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep(TICK);
          yield* Effect.ignore(savePreview);
          yield* Effect.ignore(flush);

          if (yield* ws.exists(stopPath(item)).pipe(Effect.orElseSucceed(() => false))) {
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
        plan === undefined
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

      const exit = Effect.map(commandExit, (code): Ended => ({
        status: code === 0 ? "done" : "failed",
        code,
      }));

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

      if (state.status === "done" && state.output !== undefined) {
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
            output: input.output,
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

          yield* execute(job, absCwd, source, plan).pipe(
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

  const renders: RenderJobs = { start, current, wait };

  return renders;
});

/** The renders this MCP server runs, killed when it shuts down. */
export class Renders extends Context.Service<Renders, RenderJobs>()("cutfac/Renders") {
  static readonly layer = Layer.effect(Renders, makeRenders);
}
