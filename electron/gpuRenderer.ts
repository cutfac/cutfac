import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

import {
  type Cause,
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Redacted,
  Ref,
  Schedule,
  Schema,
  Semaphore,
  type Scope,
} from "effect";
import { FetchHttpClient, HttpClient, type HttpClientError, HttpClientRequest } from "effect/http";
import { app, BrowserWindow, session } from "electron";

import { GPU_API, GPU_PAGE, GPU_UNAVAILABLE } from "../src/gpuProtocol.ts";
import { gpuCompatibility, GpuInfo } from "./gpuCompatibility.ts";
import { gpuRequest, type GpuPage } from "./gpuRequests.ts";

type Key = Redacted.Redacted<string>;

interface RendererOptions {
  readonly serverUrl: string;
  readonly boardUrl: string;
  readonly token: Key;
}

interface Lease {
  readonly id: number;
  readonly key: Key;
}

const MAX_WINDOW_JOBS = 64;

const jobKey = Schema.decodeOption(Schema.String.check(Schema.isUUID(4)));

const reply = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      id: Schema.Int,
      profile: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
    }),
    Schema.Struct({ id: Schema.Int, failure: Schema.Literals(["size", "device", "encode"]) }),
  ]),
  { onExcessProperty: "error" },
);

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

class RendererClosed extends Schema.TaggedError<RendererClosed>()("RendererClosed", {
  reason: Schema.Literals(["startup", "device", "encode", "size"]),
}) {}

class SidecarUnavailable extends Schema.TaggedError<SidecarUnavailable>()("SidecarUnavailable", {
  retryable: Schema.Boolean,
}) {}

const transportFailure = (error: Cause.TimeoutError | HttpClientError.HttpClientError) =>
  Predicate.isTagged(error, "TimeoutError") || Predicate.isTagged(error.reason, "TransportError");

const startup = () => new RendererClosed({ reason: "startup" });

const open = Effect.fn("gpu.open")(function* (page: GpuPage, lease: Ref.Ref<Option.Option<Lease>>) {
  const window = yield* Effect.acquireRelease(
    Effect.try({ try: hiddenWindow, catch: startup }),
    (created) =>
      Effect.sync(() => {
        const isolated = gpuSession();
        isolated.webRequest.onBeforeRequest((_request, answer) => answer({ cancel: true }));
        isolated.webRequest.onBeforeSendHeaders((_request, answer) => answer({ cancel: true }));

        if (!created.isDestroyed()) created.destroy();
        isolated.off("will-download", deny);
      }),
  );

  yield* Effect.try({
    try: () => {
      const { webContents } = window;
      const { id, session: isolated } = webContents;
      webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      webContents.on("will-frame-navigate", deny);
      webContents.on("will-redirect", deny);
      isolated.on("will-download", deny);
      isolated.webRequest.onBeforeRequest((request, answer) => {
        const active = Ref.getUnsafe(lease);
        answer({
          cancel:
            Option.isNone(active) || gpuRequest(page, id, request, active.value.id) === "deny",
        });
      });
      isolated.webRequest.onBeforeSendHeaders((request, answer) => {
        const active = Ref.getUnsafe(lease);

        if (Option.isNone(active)) return answer({ cancel: true });
        const access = gpuRequest(page, id, request, active.value.id);

        if (access === "deny") return answer({ cancel: true });

        for (const name of Object.keys(request.requestHeaders))
          if (name.toLowerCase() === "authorization") delete request.requestHeaders[name];

        if (access === "job")
          request.requestHeaders["Authorization"] = `Bearer ${Redacted.value(active.value.key)}`;
        answer({ requestHeaders: request.requestHeaders });
      });
    },
    catch: startup,
  });

  return window;
});

const watch = (window: BrowserWindow) =>
  Effect.callback<never, RendererClosed>((resume) => {
    const { webContents } = window;

    const remove = () => {
      if (!window.isDestroyed()) {
        window.off("closed", failed);
        window.off("unresponsive", failed);
      }

      if (!webContents.isDestroyed()) webContents.off("render-process-gone", failed);
    };

    const failed = () => {
      remove();
      resume(Effect.fail(startup()));
    };

    window.once("closed", failed);
    window.once("unresponsive", failed);
    webContents.once("render-process-gone", failed);

    return Effect.sync(remove);
  });

const execute = Effect.fn("gpu.execute")(function* (
  window: BrowserWindow,
  url: string,
  load: boolean,
  id: number,
) {
  if (load) yield* Effect.tryPromise({ try: () => window.loadURL(url), catch: startup });

  const result = yield* Effect.tryPromise({
    try: () => {
      const { webContents } = window;

      if (webContents.isCrashed() || webContents.getURL() !== url) return Promise.reject(startup());

      return webContents.executeJavaScript(`window.cutfacGpuJob(${id})`).then(reply);
    },
    catch: startup,
  });

  if (Option.isNone(result) || result.value.id !== id) return yield* startup();

  if ("failure" in result.value) return yield* new RendererClosed({ reason: result.value.failure });

  return result.value.profile;
});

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
  const sequence = yield* Ref.make(0);
  const sessionId = yield* Effect.sync(() => randomUUID());

  const next = Effect.gen(function* () {
    const response = yield* HttpClientRequest.get(`${endpoint}/next`).pipe(
      HttpClientRequest.bearerToken(token),
      client.execute,
    );

    if (response.status === 204) return Option.none<Key>();

    if (response.status !== 200)
      return yield* new SidecarUnavailable({
        retryable: [500, 502, 503, 504].includes(response.status),
      });

    const body = yield* response.text.pipe(
      Effect.mapError(() => new SidecarUnavailable({ retryable: true })),
    );

    const decoded = jobKey(body);

    if (Option.isNone(decoded)) return yield* new SidecarUnavailable({ retryable: false });

    return Option.some(Redacted.make(decoded.value));
  }).pipe(Effect.timeout("30 seconds"));

  const runJob = Effect.fn("gpu.runJob")(function* (
    window: BrowserWindow,
    lease: Ref.Ref<Option.Option<Lease>>,
    key: Key,
    load: boolean,
  ) {
    const id = yield* Ref.updateAndGet(sequence, (n) => n + 1);

    const retired = HttpClientRequest.get(`${endpoint}/wait`).pipe(
      HttpClientRequest.bearerToken(key),
      client.execute,
      Effect.timeout("30 seconds"),
      Effect.retry({
        schedule: Schedule.exponential("250 millis"),
        times: 2,
        while: transportFailure,
      }),
      Effect.repeat({ while: (response) => response.status === 202 }),
      Effect.mapError(startup),
      Effect.andThen(Effect.fail(startup())),
    );

    const run = Effect.gen(function* () {
      const profile = yield* Effect.acquireUseRelease(
        Ref.set(lease, Option.some({ key, id })),
        () => execute(window, origin + GPU_PAGE, load, id),
        () => Ref.set(lease, Option.none()),
      );

      const info = yield* Effect.tryPromise(() => app.getGPUInfo("complete")).pipe(
        Effect.timeout("10 seconds"),
        Effect.flatMap(Schema.decodeUnknownEffect(GpuInfo)),
        Effect.mapError(() => new RendererClosed({ reason: "device" })),
      );

      return gpuCompatibility(info, profile, sessionId);
    });

    // A lease retiring before main confirms completion means cancellation, timeout or shutdown.
    const compatibility = yield* Effect.raceFirst(retired, run).pipe(
      Effect.timeoutOrElse({ duration: "31 minutes", orElse: () => Effect.fail(startup()) }),
    );

    const response = yield* HttpClientRequest.post(`${endpoint}/complete`).pipe(
      HttpClientRequest.bearerToken(key),
      HttpClientRequest.setHeader("x-cutfac-compatibility", compatibility),
      client.execute,
      Effect.timeout("10 seconds"),
      Effect.mapError(startup),
    );

    if (response.status !== 204) return yield* startup();
  });

  const dispatch = Effect.gen(function* () {
    const first = yield* next;

    if (Option.isNone(first)) return;
    const active = yield* Ref.make<Option.Option<Key>>(first);
    const lease = yield* Ref.make(Option.none<Lease>());

    const batch = Effect.gen(function* () {
      const window = yield* open(page, lease);

      const jobs = Effect.gen(function* () {
        for (let index = 0; index < MAX_WINDOW_JOBS; index++) {
          const item = index === 0 ? first : yield* next;

          if (Option.isNone(item)) return;
          yield* Ref.set(active, item);
          yield* runJob(window, lease, item.value, index === 0);
          yield* Ref.set(active, Option.none());
        }
      });

      yield* Effect.raceFirst(watch(window), jobs);
    });

    yield* batch.pipe(
      Effect.scoped,
      sessionLease.withPermits(1),
      Effect.catchTag("RendererClosed", ({ reason }) =>
        Effect.gen(function* () {
          const current = yield* Ref.get(active);

          if (Option.isNone(current)) return;
          yield* HttpClientRequest.post(`${endpoint}/failed`).pipe(
            HttpClientRequest.setHeader("x-cutfac-failure", reason),
            HttpClientRequest.bearerToken(current.value),
            client.execute,
            Effect.timeout("1 second"),
            Effect.ignore,
          );
        }),
      ),
    );
  });

  yield* dispatch.pipe(
    // Only /next propagates poll errors. Close the warm window before reconnecting across --watch.
    Effect.retry({
      schedule: Schedule.min([Schedule.exponential("1 second"), Schedule.spaced("5 seconds")]),
      while: (error) =>
        Predicate.isTagged(error, "SidecarUnavailable") ? error.retryable : transportFailure(error),
    }),
    Effect.forever,
    Effect.catch(() => Effect.logWarning(GPU_UNAVAILABLE)),
    // Keep the private control channel outside the board's Chromium session.
    Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
    // Do not follow redirects or let fetch disguise a 3xx denial as a transport error.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual", cache: "no-store" }),
    Effect.forkScoped,
  );
});
