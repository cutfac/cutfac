import { Duration, Effect, Option, Schema } from "effect";

import { fileKey } from "./fileName.ts";
import { processAlive } from "./process.ts";
import { RenderProgress, RenderPreview } from "./renderProgress.ts";
import { SceneProgress } from "./sceneSchema.ts";
import { Workspace } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

/**
 * Where renders report how far they are. The agent's MCP server runs them and the board reads
 * them, two processes apart, so it goes through files. A dot folder keeps the file watcher, which
 * reloads the board, from firing on every progress write.
 */
export const RENDERS_DIR = `${STATE_DIR}/renders`;

export const renderStatePath = (item: string) => `${RENDERS_DIR}/${fileKey(item)}.json`;

/** Old renders use the item alone. New stop requests must never land on the next render. */
export const stopPath = (item: string, jobId?: string) =>
  `${RENDERS_DIR}/${fileKey(item)}${jobId === undefined ? "" : `-${fileKey(jobId)}`}.stop`;

export const RENDER_STATUSES = ["running", "done", "failed", "stopped"] as const;

export const RenderState = Schema.Struct({
  item: Schema.String,
  jobId: Schema.optional(Schema.String.check(Schema.isUUID(4))),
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
  revision: Schema.optional(Schema.String),
  digest: Schema.optional(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
  reuse: Schema.optional(Schema.Struct({ encoded: Schema.Int, reused: Schema.Int })),
  /** Whether the export mixed a new AAC track instead of reusing a cached one. */
  mixed: Schema.optional(Schema.Boolean),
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

/**
 * The item's latest render, if it had one. A render still marked running whose process is gone
 * was cut off, when its agent quit say, so it reads as stopped, ended at its last save.
 */
export const readRender = (item: string) => readRenderAt(renderStatePath(item));

const readRenderAt = Effect.fn("render.readRenderAt")(function* (path: string) {
  const ws = yield* Workspace;

  if (!(yield* ws.exists(path))) return Option.none<RenderState>();

  const state = decodeState(yield* ws.readText(path));

  if (
    Option.isSome(state) &&
    state.value.status === "running" &&
    !(yield* processAlive(state.value.owner))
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

export const ownsRender = Effect.fn("render.ownsRender")(function* (initial: RenderState) {
  return Option.exists(
    yield* readRender(initial.item),
    (state) =>
      state.status === "running" &&
      state.item === initial.item &&
      state.jobId === initial.jobId &&
      state.owner === initial.owner &&
      state.command === initial.command &&
      state.label === initial.label &&
      state.output === initial.output &&
      state.revision === initial.revision &&
      state.startedAt === initial.startedAt,
  );
});

export const discardRunning = Effect.fn("render.discardRunning")(function* (initial: RenderState) {
  const ws = yield* Workspace;

  if (!(yield* ownsRender(initial))) return;
  yield* ws.remove(renderStatePath(initial.item));
  yield* ws.remove(stopPath(initial.item, initial.jobId));
});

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

export const writeRender = Effect.fn("render.writeRender")(function* (state: RenderState) {
  const ws = yield* Workspace;
  const text = yield* Schema.encodeEffect(RenderJson)(state).pipe(Effect.orDie);

  yield* ws.writeText(renderStatePath(state.item), text);
});

export class ExportStopped extends Schema.TaggedError<ExportStopped>()("ExportStopped", {}) {}

export const checkStop = Effect.fn("render.checkStop")(function* (item: string, jobId?: string) {
  const ws = yield* Workspace;

  if (yield* ws.exists(stopPath(item, jobId))) return yield* new ExportStopped();
});

/** Ask the process running the item's render to stop it; it checks twice a second. */
export const requestStop = Effect.fn("render.requestStop")(function* (item: string) {
  const ws = yield* Workspace;
  const state = yield* readRender(item);

  if (Option.isNone(state) || state.value.status !== "running") return;
  const marker = stopPath(item, state.value.jobId);

  yield* ws.writeText(marker, "");

  if (state.value.jobId !== undefined && !(yield* ownsRender(state.value)))
    yield* Effect.ignore(ws.remove(marker));
}, Effect.uninterruptible);

/** How often a running render saves how far it is and checks whether it was asked to stop. */
export const TICK = Duration.millis(500);

/** Wait on a render another process runs by reading what it saves, until it ends. */
export const waitSaved = (item: string, timeout: Duration.Input) =>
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
