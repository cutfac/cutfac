import { fileURLToPath } from "node:url";

import {
  Cause,
  Console,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Option,
  Predicate,
  Schema,
} from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { app, BrowserWindow } from "electron";

import { AppState } from "../electron/appState.ts";
import { DEV_ENV, devLaunchOf } from "../electron/devEnv.ts";
import { isGpuWindow } from "../electron/gpuRenderer.ts";
import { NetHttpClient } from "../electron/netHttp.ts";
import { platform } from "../electron/platform.ts";
import { Settings } from "../electron/settings.ts";
import { Install, ServerEnv } from "../electron/sidecar.ts";
import { WorkspaceServer } from "../electron/workspaceServer.ts";
import { LiveComposition, type FrameRange } from "../src/core/composition.ts";
import { readRender, RenderState, waitSaved } from "../src/core/renderState.ts";
import { Workspace } from "../src/core/workspace.ts";
import { GPU_PAGE } from "../src/gpuProtocol.ts";
import { analyzePlayback, Playback } from "../web/src/webgpu-milestone3-verify/playback-metrics.ts";
import { failure, type ParityError } from "./render-parity-error.ts";
import { film, itemId, partial, samples } from "./webgpu-milestone3-fixture.ts";

declare const CUTFAC_M3_SOURCE_ROOT: string;

declare const CUTFAC_M3_PLAYBACK: boolean;

const base = fileURLToPath(new URL(".", import.meta.url));

const workspace = `${base}workspace`;

const profile = `${base}profile`;

const env = { PATH: process.env.PATH, HOME: profile, TMPDIR: base, CUTFAC_LOG_DIR: profile };

const dev = Effect.runSync(devLaunchOf);

app.setPath("userData", profile);

app.setPath("sessionData", profile);

app.setActivationPolicy("prohibited");

app.commandLine.appendSwitch("mute-audio");

app.on("window-all-closed", () => {});

const services = Layer.mergeAll(
  AppState.layer,
  NetHttpClient,
  Settings.layer({ dir: profile, defaultLibrary: workspace }),
  Workspace.layer(workspace),
  Layer.succeed(ServerEnv, env),
  Layer.succeed(Install, {
    packaged: Option.isNone(dev),
    appPath: base,
    resourcesPath: `${base}Resources`,
    logsPath: profile,
    homePath: profile,
    launchEnv: { ...env, [DEV_ENV.url]: process.env[DEV_ENV.url] },
    devPort: Option.map(dev, (launch) => launch.serverPort),
  }),
).pipe(Layer.provideMerge(platform));

const runtime = ManagedRuntime.make(WorkspaceServer.layer.pipe(Layer.provideMerge(services)));

const report = (text: string) => Console.log(`[milestone3] ${text}`);

const Adapter = Schema.Struct({
  vendor: Schema.NonEmptyString,
  architecture: Schema.String.check(Schema.isPattern(/^metal/i)),
  isFallbackAdapter: Schema.Literal(false),
});

const Bench = Schema.Struct({
  elapsedMs: Schema.Finite,
  preview: Adapter,
  stats: Schema.Struct({
    adapter: Adapter,
    codec: Schema.String.check(Schema.isPattern(/^avc[13]\.[\da-f]+$/iu)),
    framesEncoded: Schema.Literal(16),
    avgRenderMs: Schema.Finite,
  }),
});

const prefix = "data:image/png;base64,";

const Frame = Schema.Struct({
  png: Schema.String.check(Schema.isStartingWith(prefix)),
  ms: Schema.Finite,
});

const capture = Effect.fn("milestone3.capture")(function* (board: BrowserWindow, url: string) {
  const ws = yield* Workspace;

  const evaluate = <A>(name: string, code: string, schema: Schema.Decoder<A>) =>
    Effect.tryPromise({
      try: () => board.webContents.executeJavaScript(code),
      catch: (error) => {
        const frame =
          error instanceof Error ? /Preview frame \d+ failed/.exec(error.message) : null;

        return failure(frame?.[0] ?? `${name} failed in the preview window`);
      },
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.catchTag("SchemaError", () => Effect.fail(failure(`Invalid ${name} result`))),
    );

  yield* Effect.tryPromise({
    try: () => board.loadURL(`${url}webgpu-milestone3-verify.html`),
    catch: () => failure("Could not load the isolated preview"),
  });

  if (CUTFAC_M3_PLAYBACK) {
    const { adapter, trace } = yield* evaluate(
      "CompositionPreview playback",
      `window.cutfacMilestone3Playback(${JSON.stringify(itemId)})`,
      Schema.Struct({ adapter: Adapter, trace: Playback }),
    );

    const { lines, errors } = analyzePlayback(trace);
    yield* report(
      `Preview WebGPU adapter (non-fallback): ${adapter.vendor}/${adapter.architecture}`,
    );

    for (const line of lines) yield* report(line);

    if (errors.length) return yield* failure(errors.join("; "));

    return;
  }

  const { stats, elapsedMs, preview } = yield* evaluate(
    "WebGPU submit benchmark",
    `window.cutfacMilestone3Bench(${JSON.stringify(itemId)})`,
    Bench,
  );

  yield* report(
    `WebGPU adapters (non-fallback): preview ${preview.vendor}/${preview.architecture}, separate web exporter probe compositor ${stats.adapter.vendor}/${stats.adapter.architecture}`,
  );
  yield* report(
    `Separate ${stats.framesEncoded}-frame ${stats.codec} probe: compositor CPU submission only ${stats.avgRenderMs.toFixed(3)} ms/frame (excludes 3D, decode, GPU completion and encode); web exporter wall ${elapsedMs.toFixed(1)} ms`,
  );

  const seeks = yield* evaluate(
    "CompositionPreview captures",
    `window.cutfacMilestone3Capture(${JSON.stringify(itemId)}, ${JSON.stringify(samples)})`,
    Schema.Array(Frame).check(
      Schema.isMinLength(samples.length),
      Schema.isMaxLength(samples.length),
    ),
  );

  for (const [index, { png }] of seeks.entries())
    yield* ws.writeBytes(
      `.check/preview-${index}.png`,
      Buffer.from(png.slice(prefix.length), "base64"),
    );

  yield* report(
    `${seeks.length} exact CompositionPreview seeks (includes asset waits), mean ${(seeks.reduce((sum, seek) => sum + seek.ms, 0) / seeks.length).toFixed(1)} ms`,
  );
});

const hiddenRenderer = (url: string) =>
  Effect.callback<void, ParityError>((resume) => {
    const created = (_: Electron.Event, window: BrowserWindow) => {
      window.webContents.once("did-fail-load", (_event, code) =>
        resume(Effect.fail(failure(`Production renderer page failed to load: ${code}`))),
      );
      window.webContents.once("did-finish-load", () => {
        if (
          !isGpuWindow(window) ||
          window.webContents.getURL() !== new URL(GPU_PAGE, url).href ||
          window.isVisible()
        )
          resume(Effect.fail(failure("Expected a hidden desktop GPU renderer")));
        else resume(report("Production hidden renderer loaded"));
      });
    };

    app.once("browser-window-created", created);

    return Effect.sync(() => app.off("browser-window-created", created));
  });

const requestRender = Effect.fn("milestone3.requestRender")(function* (
  url: string,
  revision: string,
  range?: FrameRange,
) {
  const client = yield* HttpClient.HttpClient;
  const body = { revision, focus: 36 };

  if (!range && Option.isSome(dev)) {
    const ws = yield* Workspace;
    yield* report("Unpublished GPU film: POST /api/item/composition/download (board route)");

    const [running, { file }] = yield* Effect.all(
      [
        hiddenRenderer(url).pipe(Effect.andThen(readRender(itemId))),
        HttpClientRequest.post(`${url}api/item/composition/download?id=${itemId}`).pipe(
          HttpClientRequest.bodyJsonUnsafe(body),
          client.execute,
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(
            HttpClientResponse.schemaBodyJson(
              Schema.Struct({ file: Schema.NullOr(Schema.String) }),
            ),
          ),
          Effect.mapError(() => failure("Board download request failed")),
        ),
      ],
      { concurrency: 2 },
    );

    if (!file || Option.isNone(running))
      return yield* failure("Missing download or render receipt");
    yield* ws.writeText(".check/download", file);

    return running.value;
  }

  const [, receipt] = yield* Effect.all(
    [
      hiddenRenderer(url),
      HttpClientRequest.post(`${url}api/item/composition/export?id=${itemId}`).pipe(
        HttpClientRequest.bodyJsonUnsafe({ ...body, range }),
        client.execute,
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(RenderState)),
        Effect.mapError(() => failure("/api/item/composition/export failed")),
      ),
    ],
    { concurrency: 2 },
  );

  return receipt;
});

const render = Effect.fn("milestone3.render")(function* (
  url: string,
  revision: string,
  range?: FrameRange,
) {
  const label = range ? "partial" : "full";
  const count = range ? range.until - range.from : 72;

  const expected = range
    ? `review/ranges/${revision}-${range.from}-${range.until}.mp4`
    : film.output;

  const start = yield* requestRender(url, revision, range);

  if (start.output !== expected || start.revision !== revision || start.status !== "running")
    return yield* failure(`${label}: unexpected render receipt`);

  const done = yield* waitSaved(itemId, "90 seconds");

  if (Option.isNone(done)) return yield* failure(`${label}: item render status unavailable`);
  const state = done.value;

  if (
    state.status !== "done" ||
    state.code !== 0 ||
    state.startedAt !== start.startedAt ||
    state.output !== expected ||
    state.revision !== revision ||
    state.endedAt === undefined ||
    state.reuse?.encoded !== count
  ) {
    const reason =
      /requires GPU rendering|desktop GPU renderer (?:closed unexpectedly|did not start)|WebGPU or H\.264 encoding is unavailable|GPU export (?:failed|timed out)|Could not save the GPU video|Export mismatch|ffmpeg exited with code \d+|ffprobe exited with code \d+|Use a self-contained GLB|changed during the export|Could not (?:write|read|resolve)|Check the video and its offset/.exec(
        state.log.join("\n"),
      );

    return yield* failure(
      `${label}: item render ${state.status}, encoded ${state.reuse?.encoded ?? 0}/${count}; ${reason?.[0] ?? "no recognized diagnostic"}`,
    );
  }

  const ms = state.endedAt - state.startedAt;
  yield* report(
    `${label}: production item render start→${state.status} ${ms} ms, encoded ${state.reuse.encoded}/${count} (${((1000 * count) / ms).toFixed(1)} fps, includes setup, decode, render, encode, AAC mix/mux and publication)`,
  );
});

const run = Effect.gen(function* () {
  yield* Effect.promise(() => app.whenReady());

  if (Option.isSome(dev)) {
    // Electron's default launcher uses this bootstrap method, absent from the public types.
    const launcher: Electron.App & { setAppPath?: (directory: string) => void } = app;

    if (!launcher.setAppPath)
      return yield* failure("Electron cannot set the development source root");
    launcher.setAppPath(CUTFAC_M3_SOURCE_ROOT);

    if (app.getAppPath() !== CUTFAC_M3_SOURCE_ROOT)
      return yield* failure("Unexpected development source root");
  }

  const board = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new BrowserWindow({
          width: film.width,
          height: film.height,
          show: false,
          focusable: false,
          skipTaskbar: true,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
          },
        }),
    ),
    (window) => Effect.sync(() => window.destroy()),
  );

  const server = yield* WorkspaceServer;

  const active = yield* server
    .serve(workspace)
    .pipe(Effect.mapError(() => failure("WorkspaceServer startup failed")));

  if (Option.isNone(active)) return yield* failure("WorkspaceServer did not serve the fixture");

  const url = Option.match(dev, {
    onNone: () => active.value.url,
    onSome: (launch) => `${launch.url}/`,
  });

  const live = HttpClient.get(`${url}api/item/composition?id=${itemId}`).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(LiveComposition)),
    Effect.mapError(() => failure("Cannot read the live composition")),
  );

  const { revision, published } = yield* live;

  if (published) return yield* failure("Expected an unpublished film");
  yield* capture(board, url);

  if (CUTFAC_M3_PLAYBACK) return;

  for (const range of [undefined, partial]) {
    yield* render(url, revision, range);
    const current = yield* live;

    if (!current.published || current.revision !== revision)
      return yield* failure("Wrong or missing published master");
  }
});

// Electron waits for ESM evaluation before it fires ready; don't top-level await it.
void runtime
  .runPromiseExit(run.pipe(Effect.scoped, Effect.timeout("220 seconds")))
  .then((result) => {
    if (Exit.isFailure(result)) {
      const error = Cause.findErrorOption(result.cause);

      const detail =
        Option.isSome(error) && Predicate.isTagged(error.value, "ParityError")
          ? error.value.message
          : "Desktop run failed or timed out";

      Effect.runSync(report(`FAIL: ${detail}`));
    }

    return runtime.dispose().then(() => app.exit(Exit.isSuccess(result) ? 0 : 1));
  });
