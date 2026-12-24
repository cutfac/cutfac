import { pathToFileURL } from "node:url";

import {
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Ref,
  Schedule,
  Schema,
  Semaphore,
  type Scope,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { app, BrowserWindow, session } from "electron";

import { GPU_API, GPU_PAGE, GPU_UNAVAILABLE } from "../src/gpuProtocol.ts";
import { gpuRequest, type GpuPage } from "./gpuRequests.ts";

interface RendererOptions {
  readonly serverUrl: string;
  readonly boardUrl: string;
  readonly token: Redacted.Redacted<string>;
}

const jobKey = Schema.decodeOption(Schema.String.check(Schema.isUUID(4)));

const local = Schema.decodeOption(
  Schema.String.check(
    Schema.isPattern(/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/),
    Schema.makeFilter((url) => URL.canParse(url)),
  ),
);

const gpuSession = () => session.fromPartition("cutfac-gpu", { cache: false });

export const isGpuWindow = (window: BrowserWindow) => window.webContents.session === gpuSession();

// A session supports only one listener per webRequest event, including during a sidecar switch.
const sessionLease = Semaphore.makeUnsafe(1);

const deny = (event: Electron.Event) => event.preventDefault();

const hiddenWindow = () => {
  const isolated = gpuSession();
  isolated.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  isolated.setPermissionCheckHandler(() => false);

  return new BrowserWindow({
    show: false,
    focusable: false,
    skipTaskbar: true,
    webPreferences: {
      session: isolated,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      devTools: false,
      disableDialogs: true,
    },
  });
};

class RendererClosed extends Schema.TaggedError<RendererClosed>()("RendererClosed", {}) {}

const runJob = Effect.fn("gpu.runJob")(
  function* (
    page: GpuPage,
    endpoint: string,
    key: Redacted.Redacted<string>,
    client: HttpClient.HttpClient,
  ) {
    const window = yield* Effect.acquireRelease(Effect.try(hiddenWindow), (created) =>
      Effect.sync(() => {
        if (!created.isDestroyed()) created.destroy();
      }),
    );

    const { webContents } = window;
    const { id, session: isolated } = webContents;
    const lease = yield* Ref.make(Option.some(key));

    yield* Effect.addFinalizer(() =>
      Effect.andThen(
        Ref.set(lease, Option.none()),
        Effect.sync(() => {
          isolated.webRequest.onBeforeRequest((_request, answer) => answer({ cancel: true }));
          isolated.webRequest.onBeforeSendHeaders(null);
          isolated.off("will-download", deny);

          if (!webContents.isDestroyed()) {
            webContents.off("will-frame-navigate", deny);
            webContents.off("will-redirect", deny);
          }
        }),
      ),
    );

    yield* Effect.try(() => {
      webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      webContents.on("will-frame-navigate", deny);
      webContents.on("will-redirect", deny);
      isolated.on("will-download", deny);
      isolated.webRequest.onBeforeRequest((request, answer) =>
        answer({
          cancel: Option.isNone(Ref.getUnsafe(lease)) || gpuRequest(page, id, request) === "deny",
        }),
      );
      isolated.webRequest.onBeforeSendHeaders((request, answer) => {
        const active = Ref.getUnsafe(lease);
        const access = gpuRequest(page, id, request);

        if (Option.isNone(active) || access === "deny") return answer({ cancel: true });

        for (const name of Object.keys(request.requestHeaders))
          if (name.toLowerCase() === "authorization") delete request.requestHeaders[name];

        if (access === "job")
          request.requestHeaders["Authorization"] = `Bearer ${Redacted.value(active.value)}`;
        answer({ requestHeaders: request.requestHeaders });
      });
    });

    const watch = Effect.callback<never, RendererClosed>((resume) => {
      const remove = () => {
        if (!window.isDestroyed()) {
          window.off("closed", failed);
          window.off("unresponsive", failed);
        }

        if (!webContents.isDestroyed()) webContents.off("render-process-gone", failed);
      };

      const failed = () => {
        remove();
        resume(Effect.fail(new RendererClosed()));
      };

      window.once("closed", failed);
      window.once("unresponsive", failed);
      webContents.once("render-process-gone", failed);

      return Effect.sync(remove);
    });

    const load = Effect.tryPromise(() => window.loadURL(page.origin + GPU_PAGE)).pipe(
      Effect.andThen(Effect.never),
    );

    const retired = HttpClientRequest.get(`${endpoint}/wait`).pipe(
      HttpClientRequest.bearerToken(key),
      client.execute,
      Effect.timeout("30 seconds"),
      Effect.repeat({ while: (response) => response.status === 202 }),
    );

    yield* Effect.raceAllFirst([watch, load, retired]);
  },
  Effect.scoped,
  sessionLease.withPermits(1),
);

/** After app.whenReady(), keep this scope open for exactly one running sidecar. */
export const startGpuRenderer = Effect.fn("gpu.start")(function* ({
  serverUrl,
  boardUrl,
  token,
}: RendererOptions): Effect.fn.Return<void, never, Scope.Scope> {
  if (Option.isNone(local(serverUrl)) || Option.isNone(local(boardUrl)))
    return yield* Effect.logWarning(GPU_UNAVAILABLE);
  const endpoint = new URL(GPU_API, serverUrl).href;
  const origin = new URL(boardUrl).origin;

  const page: GpuPage =
    origin === new URL(serverUrl).origin
      ? { origin }
      : { origin, viteRoot: `/@fs/${pathToFileURL(app.getAppPath()).pathname.slice(1)}/` };

  const client = Context.get(yield* Layer.build(FetchHttpClient.layer), HttpClient.HttpClient);

  const dispatch = Effect.gen(function* () {
    const response = yield* HttpClientRequest.get(`${endpoint}/next`).pipe(
      HttpClientRequest.bearerToken(token),
      client.execute,
      Effect.timeout("30 seconds"),
      Effect.retry({ schedule: Schedule.exponential("1 second"), times: 4 }),
    );

    if (response.status === 204) return;

    if (response.status !== 200) return yield* new RendererClosed();
    const decoded = jobKey(yield* response.text);

    if (Option.isNone(decoded)) return yield* new RendererClosed();
    const key = Redacted.make(decoded.value);

    const failed = HttpClientRequest.post(`${endpoint}/failed`).pipe(
      HttpClientRequest.setHeader("x-cutfac-failure", "startup"),
      HttpClientRequest.bearerToken(key),
      client.execute,
      Effect.timeout("1 second"),
      Effect.ignore,
    );

    yield* runJob(page, endpoint, key, client).pipe(
      Effect.onError(() => failed),
      Effect.ignore,
    );
  });

  yield* dispatch.pipe(
    Effect.forever,
    Effect.catch(() => Effect.logWarning(GPU_UNAVAILABLE)),
    // The app's memoized HTTP layer uses Chromium. Keep this private loopback control channel
    // outside the board session and its browser fetch metadata.
    Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error", cache: "no-store" }),
    Effect.forkScoped,
  );
});
