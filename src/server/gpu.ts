import {
  Config,
  Console,
  Crypto,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  Semaphore,
  Stdio,
  Stream,
} from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { captionPixels } from "../core/caption.ts";
import type { Composition } from "../core/composition.ts";
import { newUuid } from "../core/crypto.ts";
import { CommandFailed } from "../core/errors.ts";
import { GpuFrameExporter, type GpuFrameJob } from "../core/gpuFrameExporter.ts";
import { Workspace } from "../core/workspace.ts";
import { gpuMedia, type GpuProbe } from "../gpuManifest.ts";
import {
  GPU_API,
  GPU_READY,
  GPU_SEGMENT_BYTES,
  GPU_SEGMENT_TOO_LARGE,
  GPU_STDIN,
  GPU_UNAVAILABLE,
} from "../gpuProtocol.ts";
import { workspaceFile } from "./files.ts";
import { ServerShutdown } from "./sse.ts";

const readKey = Schema.decodeOption(Schema.String.check(Schema.isUUID(4)));

export const desktopGpuToken = Effect.fn("gpu.desktopToken")(function* (hostname: string) {
  if (hostname !== "127.0.0.1") return Option.none<Redacted.Redacted<string>>();
  const enabled = yield* Config.String(GPU_STDIN).pipe(Effect.orElseSucceed(() => ""));

  if (enabled !== "1") return Option.none<Redacted.Redacted<string>>();
  const stdio = yield* Stdio.Stdio;

  if (yield* stdio.stdinIsTerminal) return yield* new CommandFailed({ message: GPU_UNAVAILABLE });
  // Bun --watch re-execs the server. Ask for a fresh line on each boot, not an inherited secret.
  yield* Console.log(GPU_READY);

  const line = yield* stdio.stdin.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runHead,
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(Option.none<string>),
  );

  const token = Option.flatMap(line, readKey);

  if (Option.isNone(token)) return yield* new CommandFailed({ message: GPU_UNAVAILABLE });

  return Option.some(Redacted.make(token.value));
});

type Work =
  | { readonly probe: typeof GpuProbe.Type }
  | { readonly job: GpuFrameJob; readonly media: ReturnType<typeof gpuMedia> };

interface Pending {
  readonly key: Redacted.Redacted<string>;
  readonly work: Work;
  readonly started: Deferred.Deferred<void>;
  readonly bytes: Ref.Ref<Option.Option<Uint8Array>>;
  readonly result: Deferred.Deferred<string, CommandFailed>;
  readonly retired: Deferred.Deferred<boolean>;
}

const fail = (message: string) => new CommandFailed({ message });

const noStore = { "cache-control": "no-store" };

const empty = (status: number) => HttpServerResponse.empty({ status, headers: noStore });

const index = HttpRouter.schemaPathParams(
  Schema.Struct({
    index: Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  }),
);

const upload = HttpServerRequest.schemaHeaders(
  Schema.Struct({
    "content-type": Schema.Literal("video/mp4"),
    "content-length": Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
  }),
);

const completion = HttpServerRequest.schemaHeaders(
  Schema.Struct({
    "x-cutfac-compatibility": Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  }),
);

const failure = HttpServerRequest.schemaHeaders(
  Schema.Struct({
    "x-cutfac-failure": Schema.Literals(["startup", "size", "device", "encode"]),
  }),
);

const authorized = (
  request: HttpServerRequest.HttpServerRequest,
  token: Redacted.Redacted<string>,
) => {
  const { host, origin, authorization } = request.headers;
  const site = request.headers["sec-fetch-site"];

  return (
    host !== undefined &&
    /^(127\.0\.0\.1|localhost)(?::\d+)?$/.test(host) &&
    (origin === undefined || origin === `http://${host}`) &&
    (site === undefined || site === "same-origin") &&
    authorization === `Bearer ${Redacted.value(token)}`
  );
};

const rendererFailure = (code: string) => {
  switch (code) {
    case "startup":
      return fail("The desktop GPU renderer closed unexpectedly. Restart Cutfac and try again.");
    case "size":
      return fail(GPU_SEGMENT_TOO_LARGE);
    case "device":
      return fail("WebGPU or H.264 encoding is unavailable. Check this device's GPU support.");
    default:
      return fail("GPU export failed. Check the selected media and try a shorter range.");
  }
};

const reject = Effect.fn("gpu.reject")(function* (
  pending: Pending,
  error: CommandFailed,
  status: number,
) {
  if (yield* Deferred.isDone(pending.retired)) return empty(410);

  if (!(yield* Deferred.fail(pending.result, error))) return empty(409);
  yield* Deferred.succeed(pending.started, undefined);
  yield* Deferred.await(pending.retired);

  return empty(status);
});

const receive = Effect.fn("gpu.receive")(function* (pending: Pending) {
  if ("probe" in pending.work || !(yield* Deferred.isDone(pending.started))) return empty(409);

  if (Option.isSome(yield* Ref.get(pending.bytes))) return empty(409);
  const request = yield* HttpServerRequest.HttpServerRequest;
  const length = (yield* upload)["content-length"];

  if (length > GPU_SEGMENT_BYTES) return yield* reject(pending, rendererFailure("size"), 413);
  const bytes = new Uint8Array(length);

  const received = yield* request.stream.pipe(
    Stream.runFoldEffect(
      () => 0,
      (offset, chunk) => {
        if (offset + chunk.length > length) return Effect.fail(fail("Invalid GPU upload length."));
        bytes.set(chunk, offset);

        return Effect.succeed(offset + chunk.length);
      },
    ),
    Effect.raceFirst(Effect.as(Deferred.await(pending.retired), -1)),
  );

  if (received < 0) return empty(410);

  if (received !== length) return empty(400);

  if (yield* Deferred.isDone(pending.result)) return empty(409);

  if (yield* Deferred.isDone(pending.retired)) return empty(410);
  yield* Ref.set(pending.bytes, Option.some(bytes));

  return empty(204);
});

// Uploads are provisional. Only the main process can confirm the page finished in this lease.
const complete = Effect.fn("gpu.complete")(function* (pending: Pending) {
  const compatibility = (yield* completion)["x-cutfac-compatibility"];

  if (!(yield* Deferred.isDone(pending.started))) return empty(409);

  if ("job" in pending.work) {
    if (Option.isNone(yield* Ref.get(pending.bytes))) return empty(409);

    if (pending.work.job.compatibility !== compatibility)
      return yield* reject(pending, fail("GPU renderer compatibility changed. Export again."), 409);
  }

  if (!(yield* Deferred.succeed(pending.result, compatibility))) return empty(409);

  return empty((yield* Deferred.await(pending.retired)) ? 204 : 410);
});

const source = Effect.fn("gpu.source")(function* ({ work }: Pending) {
  if ("probe" in work) return empty(404);
  const { job, media } = work;
  const name = media.sources[(yield* index).index];

  if (name === undefined) return empty(404);
  const pin = job.assets.get(name);

  if (pin === undefined) return empty(404);
  const ws = yield* Workspace;

  return yield* workspaceFile(ws.rel(pin.path), { name, digest: pin.digest });
});

const caption = Effect.fn("gpu.caption")(function* ({ work }: Pending) {
  if ("probe" in work) return empty(404);
  const { job, media } = work;
  const layer = media.captions[(yield* index).index];

  if (layer === undefined) return empty(404);
  const png = yield* captionPixels(layer, job.film.width);

  return HttpServerResponse.uint8Array(png, { contentType: "image/png", headers: noStore });
});

export const gpuLayers = Effect.fn("gpu.layers")(function* (token: Redacted.Redacted<string>) {
  const crypto = yield* Crypto.Crypto;
  const shutdown = yield* ServerShutdown;
  const lock = yield* Semaphore.make(1);
  const uploading = yield* Semaphore.make(1);
  const slot = yield* Ref.make(yield* Deferred.make<Pending>());

  const submit = Effect.fn("gpu.submit")(function* (work: Work) {
    const active = yield* Ref.get(slot);
    const next = yield* Deferred.make<Pending>();
    const started = yield* Deferred.make<void>();
    const bytes = yield* Ref.make(Option.none<Uint8Array>());
    const result = yield* Deferred.make<string, CommandFailed>();
    const retired = yield* Deferred.make<boolean>();
    const key = Redacted.make(yield* newUuid.pipe(Effect.provideService(Crypto.Crypto, crypto)));
    const pending = { key, work, started, bytes, result, retired };
    const probe = "probe" in work;

    const compatibility = yield* Effect.acquireUseRelease(
      Deferred.succeed(active, pending),
      () =>
        Deferred.await(started).pipe(
          Effect.timeoutOrElse({
            duration: "45 seconds",
            orElse: () =>
              Effect.fail(fail("The desktop GPU renderer did not start. Restart Cutfac.")),
          }),
          Effect.andThen(Deferred.await(result)),
          Effect.timeoutOrElse({
            duration: probe ? "1 minute" : "30 minutes",
            orElse: () =>
              Effect.fail(
                fail(probe ? GPU_UNAVAILABLE : "GPU export timed out. Export a shorter range."),
              ),
          }),
          Effect.raceFirst(Effect.andThen(shutdown.signal, Effect.fail(fail(GPU_UNAVAILABLE)))),
        ),
      (_, exit) =>
        Ref.set(slot, next).pipe(Effect.andThen(Deferred.succeed(retired, Exit.isSuccess(exit)))),
    );

    return { compatibility, bytes: yield* Ref.get(bytes) };
  });

  const compatibility = Effect.fn("gpu.compatibility")(function* ({
    width,
    height,
    fps,
  }: Composition) {
    const result = yield* submit({ probe: { width, height, fps: fps.num / fps.den } });

    return result.compatibility;
  }, lock.withPermits(1));

  const render = Effect.fn("gpu.render")(function* (job: GpuFrameJob) {
    const ws = yield* Workspace;
    const { bytes } = yield* submit({ job, media: gpuMedia(job) });

    if (Option.isNone(bytes)) return yield* rendererFailure("encode");
    const parent = job.destination.split("/").slice(0, -1).join("/");

    yield* ws.safeDirectory(parent).pipe(
      Effect.andThen(ws.writeBytes(job.destination, bytes.value)),
      Effect.mapError(() => fail("Could not save the GPU video. Check workspace disk space.")),
    );
  }, lock.withPermits(1));

  const next = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    if (!authorized(request, token)) return empty(403);
    const active = yield* Ref.get(slot);

    return yield* Deferred.await(active).pipe(
      Effect.timeoutOption("20 seconds"),
      Effect.map(
        Option.match({
          onNone: () => empty(204),
          onSome: ({ key }) => HttpServerResponse.text(Redacted.value(key), { headers: noStore }),
        }),
      ),
      Effect.raceFirst(Effect.as(shutdown.signal, empty(503))),
    );
  });

  const route = <E, R>(
    method: "GET" | "POST",
    path: string,
    handle: (pending: Pending) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) =>
    HttpRouter.add(
      method,
      `${GPU_API}/${path}`,
      Effect.gen(function* () {
        const active = yield* Ref.get(slot);

        if (!(yield* Deferred.isDone(active))) return empty(403);
        const pending = yield* Deferred.await(active);
        const request = yield* HttpServerRequest.HttpServerRequest;

        if (!authorized(request, pending.key)) return empty(403);

        if (yield* Deferred.isDone(pending.retired)) return empty(410);

        if (yield* Deferred.isDone(pending.result)) return empty(409);

        return yield* handle(pending).pipe(Effect.orElseSucceed(() => empty(400)));
      }),
    );

  const routes = Layer.mergeAll(
    HttpRouter.add("GET", `${GPU_API}/next`, next),
    route("GET", "manifest", ({ started, work }) => {
      const manifest =
        "probe" in work ? work.probe : { film: work.job.film, range: work.job.range };

      return Effect.as(
        Deferred.succeed(started, undefined),
        HttpServerResponse.jsonUnsafe(manifest, { headers: noStore }),
      );
    }),
    route("GET", "source/:index", source),
    route("GET", "caption/:index", caption),
    route("GET", "wait", ({ retired }) =>
      Deferred.await(retired).pipe(
        Effect.raceFirst(shutdown.signal),
        Effect.timeoutOption("20 seconds"),
        Effect.map((done) => empty(Option.isSome(done) ? 204 : 202)),
      ),
    ),
    route("POST", "result", (pending) =>
      receive(pending).pipe(
        uploading.withPermitsIfAvailable(1),
        Effect.map(Option.getOrElse(() => empty(409))),
      ),
    ),
    route("POST", "complete", complete),
    route("POST", "failed", (pending) =>
      Effect.flatMap(failure, (headers) =>
        reject(pending, rendererFailure(headers["x-cutfac-failure"]), 204),
      ),
    ),
  );

  return { routes, exporter: Layer.succeed(GpuFrameExporter, { compatibility, render }) };
});
