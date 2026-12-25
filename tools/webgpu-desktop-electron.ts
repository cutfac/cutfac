import { fileURLToPath } from "node:url";

import {
  Cause,
  Console,
  type Crypto,
  Deferred,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Option,
  Ref,
  Schema,
  type Scope,
} from "effect";
import type { HttpClient } from "effect/http";
import type { ChildProcessSpawner } from "effect/process";
import { app, type BrowserWindow } from "electron";

import { AppState } from "../electron/appState.ts";
import { DEV_ENV, devLaunchOf } from "../electron/devEnv.ts";
import { isGpuWindow } from "../electron/gpuRenderer.ts";
import { NetHttpClient } from "../electron/netHttp.ts";
import { platform } from "../electron/platform.ts";
import { Settings } from "../electron/settings.ts";
import { Install, ServerEnv } from "../electron/sidecar.ts";
import { WorkspaceServer } from "../electron/workspaceServer.ts";
import { Workspace } from "../src/core/workspace.ts";
import { GPU_API, GPU_PAGE } from "../src/gpuProtocol.ts";
import { failure, ParityError } from "./render-parity-error.ts";

declare const CUTFAC_GPU_SOURCE_ROOT: string;

declare const CUTFAC_GPU_MODE: string;

declare const CUTFAC_GPU_MILESTONE: 3 | 4 | 5 | 6;

export const mode = CUTFAC_GPU_MODE;

const base = fileURLToPath(new URL(".", import.meta.url));

const workspace = `${base}workspace`;

const profile = `${base}profile`;

const env = {
  PATH: process.env.PATH,
  HOME: profile,
  TMPDIR: base,
  CUTFAC_LOG_DIR: CUTFAC_GPU_MILESTONE === 5 ? undefined : profile,
};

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

export const report = (text: string) => Console.log(`[milestone${CUTFAC_GPU_MILESTONE}] ${text}`);

export const Adapter = Schema.Struct({
  vendor: Schema.NonEmptyString,
  architecture: Schema.String.check(Schema.isPattern(/^metal/i)),
  isFallbackAdapter: Schema.Literal(false),
});

const serve = Effect.gen(function* () {
  yield* Effect.promise(() => app.whenReady());

  if (Option.isSome(dev) !== (mode === "--dev"))
    return yield* failure("Unexpected desktop launch mode");

  if (Option.isSome(dev)) {
    // Electron's default launcher uses this bootstrap method, absent from the public types.
    const launcher: Electron.App & { setAppPath?: (directory: string) => void } = app;

    if (!launcher.setAppPath)
      return yield* failure("Electron cannot set the development source root");
    launcher.setAppPath(CUTFAC_GPU_SOURCE_ROOT);

    if (app.getAppPath() !== CUTFAC_GPU_SOURCE_ROOT)
      return yield* failure("Unexpected development source root");
  }

  const server = yield* WorkspaceServer;

  const active = yield* server
    .serve(workspace)
    .pipe(Effect.mapError(() => failure("WorkspaceServer startup failed")));

  if (Option.isNone(active)) return yield* failure("WorkspaceServer did not serve the fixture");

  return Option.match(dev, {
    onNone: () => active.value.url,
    onSome: (launch) => `${launch.url}/`,
  });
});

export function runDesktop<E>(
  work: (
    url: string,
  ) => Effect.Effect<
    void,
    E,
    | Workspace
    | HttpClient.HttpClient
    | Scope.Scope
    | Crypto.Crypto
    | ChildProcessSpawner.ChildProcessSpawner
  >,
) {
  const run = serve.pipe(
    Effect.flatMap(work),
    Effect.scoped,
    Effect.timeout(CUTFAC_GPU_MILESTONE === 3 ? "220 seconds" : "24 minutes"),
  );

  // Electron waits for ESM evaluation before it fires ready; don't top-level await it.
  void runtime.runPromiseExit(run).then((result) => {
    if (Exit.isFailure(result)) {
      const error = Cause.findErrorOption(result.cause);

      const detail =
        Option.isSome(error) && error.value instanceof ParityError
          ? error.value.message
          : "Desktop run failed or timed out";

      Effect.runSync(report(`FAIL: ${detail}`));
    }

    return runtime.dispose().then(() => app.exit(Exit.isSuccess(result) ? 0 : 1));
  });
}

const observe = (event: Effect.Effect<void>) => runtime.runSync(event);

const workingSet = (window: BrowserWindow) =>
  Effect.try(() => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return "working set unavailable";
    const pid = window.webContents.getOSProcessId();
    const memory = app.getAppMetrics().find((entry) => pid > 0 && entry.pid === pid)?.memory;

    if (memory && memory.peakWorkingSetSize > 0)
      return `peak working set ${memory.peakWorkingSetSize} KiB`;

    if (memory && memory.workingSetSize > 0)
      return `in-use working set at upload ${memory.workingSetSize} KiB`;

    return "working set unavailable";
  }).pipe(Effect.orElseSucceed(() => "working set unavailable"));

interface MediaWait {
  readonly manifests: number;
  readonly seen: Deferred.Deferred<BrowserWindow>;
}

export const watchRenderer = Effect.fn("desktop.watchRenderer")(function* (url: string) {
  const first = yield* Deferred.make<BrowserWindow, ParityError>();
  const counts = yield* Ref.make({ windows: 0, loads: 0, manifests: 0, uploads: 0, problem: "" });
  const memory = yield* Ref.make("working set unavailable");
  const pending = yield* Ref.make(Option.none<MediaWait>());
  const page = new URL(GPU_PAGE, url).href;
  const api = new URL(GPU_API, url).href;
  const sessions = new Set<Electron.Session>();

  const invalid = (problem: string) => {
    observe(Ref.update(counts, (state) => ({ ...state, problem })));
    Deferred.doneUnsafe(first, Effect.fail(failure(problem)));
  };

  const completed = (window: BrowserWindow, details: Electron.OnCompletedListenerDetails) => {
    const { url: target, method, statusCode, webContentsId } = details;
    const path = target.split("?", 1)[0];

    if (method === "GET" && path === `${api}/manifest` && statusCode === 200)
      observe(Ref.update(counts, (s) => ({ ...s, manifests: s.manifests + 1 })));

    if (method === "POST" && path === `${api}/result` && statusCode === 204) {
      if (mode === "--large")
        observe(workingSet(window).pipe(Effect.flatMap((value) => Ref.set(memory, value))));
      observe(Ref.update(counts, (s) => ({ ...s, uploads: s.uploads + 1 })));
    }

    const wait = Ref.getUnsafe(pending);

    if (
      Option.isSome(wait) &&
      method === "GET" &&
      path?.startsWith(`${api}/source/`) &&
      (statusCode === 200 || statusCode === 206) &&
      !window.isDestroyed() &&
      !window.webContents.isDestroyed() &&
      webContentsId === window.webContents.id &&
      Ref.getUnsafe(counts).manifests >= wait.value.manifests
    )
      Deferred.doneUnsafe(wait.value.seen, Effect.succeed(window));
  };

  const created = (_: Electron.Event, window: BrowserWindow) => {
    const { webContents } = window;
    const isolated = webContents.session;

    if (
      !isGpuWindow(window) ||
      isolated.isPersistent() ||
      window.isVisible() ||
      window.isFocusable()
    )
      return invalid("Expected an isolated, hidden desktop GPU renderer");

    observe(Ref.update(counts, (s) => ({ ...s, windows: s.windows + 1 })));

    sessions.add(isolated);
    // Observe completions only. The production request/authorization handlers stay in charge.
    isolated.webRequest.onCompleted((details) => completed(window, details));

    window.once("show", () => invalid("A production GPU renderer became visible"));
    webContents.on("did-fail-load", (_event, code) =>
      invalid(`Production renderer page failed to load: ${code}`),
    );
    webContents.on("did-finish-load", () => {
      if (!isGpuWindow(window) || webContents.getURL() !== page || window.isVisible())
        return invalid("Unexpected production renderer page");

      observe(Ref.update(counts, (s) => ({ ...s, loads: s.loads + 1 })));
      Deferred.doneUnsafe(first, Effect.succeed(window));
    });
  };

  yield* Effect.acquireRelease(
    Effect.sync(() => app.on("browser-window-created", created)),
    () =>
      Effect.sync(() => {
        app.off("browser-window-created", created);

        for (const session of sessions) session.webRequest.onCompleted(null);
      }),
  );

  const snapshot = Effect.gen(function* () {
    const state = yield* Ref.get(counts);

    if (state.problem) return yield* failure(state.problem);

    return state;
  });

  const nextMedia = Effect.fnUntraced(function* (jobs: number) {
    const seen = yield* Deferred.make<BrowserWindow>();
    const manifests = (yield* snapshot).manifests + jobs;
    yield* Effect.acquireRelease(Ref.set(pending, Option.some({ seen, manifests })), () =>
      Ref.set(pending, Option.none()),
    );

    const wait = Deferred.await(seen).pipe(
      Effect.timeoutOrElse({
        duration: "30 seconds",
        orElse: () => Effect.fail(failure("No active GPU source response")),
      }),
    );

    return { wait };
  });

  return { first: Deferred.await(first), snapshot, nextMedia, memory: Ref.get(memory) };
});
