import {
  Config,
  Console,
  Crypto,
  Deferred,
  Effect,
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
import { newUuid } from "../core/crypto.ts";
import { CommandFailed } from "../core/errors.ts";
import { GpuFrameExporter, type GpuFrameJob } from "../core/gpuFrameExporter.ts";
import { Workspace } from "../core/workspace.ts";
import { gpuMedia } from "../gpuManifest.ts";
import { GPU_API, GPU_READY, GPU_STDIN, GPU_UNAVAILABLE } from "../gpuProtocol.ts";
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

interface Pending {
  readonly key: Redacted.Redacted<string>;
  readonly job: GpuFrameJob;
  readonly media: ReturnType<typeof gpuMedia>;
  readonly started: Deferred.Deferred<void>;
  readonly result: Deferred.Deferred<Uint8Array, CommandFailed>;
  readonly retired: Deferred.Deferred<void>;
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
    "content-length": Schema.FiniteFromString.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 1, maximum: 512 * 1024 * 1024 }),
    ),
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

const rendererFailure = (code: string | undefined) => {
  switch (code) {
    case "startup":
      return fail("The desktop GPU renderer closed unexpectedly. Restart Cutfac and try again.");
    case "size":
      return fail("GPU export exceeds 512 MiB. Export a shorter range.");
    case "device":
      return fail("WebGPU or H.264 encoding is unavailable. Check this device's GPU support.");
    default:
      return fail("GPU export failed. Check the selected media and try a shorter range.");
  }
};

const receive = Effect.fn("gpu.receive")(function* (pending: Pending) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const headers = yield* upload;
  const bytes = new Uint8Array(yield* request.arrayBuffer);

  if (bytes.length !== headers["content-length"]) return empty(400);

  if (yield* Deferred.isDone(pending.retired)) return empty(410);

  return empty((yield* Deferred.succeed(pending.result, bytes)) ? 204 : 409);
});

const source = Effect.fn("gpu.source")(function* ({ job, media }: Pending) {
  const name = media.sources[(yield* index).index];

  if (name === undefined) return empty(404);
  const pin = job.assets.get(name);

  if (pin === undefined) return empty(404);
  const ws = yield* Workspace;

  return yield* workspaceFile(ws.rel(pin.path), { name, digest: pin.digest });
});

const caption = Effect.fn("gpu.caption")(function* ({ job, media }: Pending) {
  const layer = media.captions[(yield* index).index];

  if (layer === undefined) return empty(404);
  const png = yield* captionPixels(layer, job.film.width);

  return HttpServerResponse.uint8Array(png, { contentType: "image/png", headers: noStore });
});

export const gpuLayers = Effect.fn("gpu.layers")(function* (token: Redacted.Redacted<string>) {
  const crypto = yield* Crypto.Crypto;
  const shutdown = yield* ServerShutdown;
  const lock = yield* Semaphore.make(1);
  const slot = yield* Ref.make(yield* Deferred.make<Pending>());

  const render = Effect.fn("gpu.render")(function* (job: GpuFrameJob) {
    const ws = yield* Workspace;
    const active = yield* Ref.get(slot);
    const next = yield* Deferred.make<Pending>();
    const started = yield* Deferred.make<void>();
    const result = yield* Deferred.make<Uint8Array, CommandFailed>();
    const retired = yield* Deferred.make<void>();
    const key = Redacted.make(yield* newUuid.pipe(Effect.provideService(Crypto.Crypto, crypto)));
    const pending = { job, media: gpuMedia(job), key, started, result, retired };
    const release = Ref.set(slot, next).pipe(Effect.andThen(Deferred.succeed(retired, undefined)));

    const bytes = yield* Effect.acquireUseRelease(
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
            duration: "30 minutes",
            orElse: () => Effect.fail(fail("GPU export timed out. Export a shorter range.")),
          }),
        ),
      () => release,
    );

    const parent = job.destination.split("/").slice(0, -1).join("/");

    yield* ws.safeDirectory(parent).pipe(
      Effect.andThen(ws.writeBytes(job.destination, bytes)),
      Effect.mapError(() => fail("Could not save the GPU video. Check workspace disk space.")),
    );
  }, lock.withPermits(1));

  const next = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    if (!authorized(request, token)) return empty(403);
    const active = yield* Ref.get(slot);

    const ready = yield* Deferred.await(active).pipe(
      Effect.timeoutOption("20 seconds"),
      Effect.raceFirst(Effect.as(shutdown.signal, Option.none<Pending>())),
    );

    return Option.match(ready, {
      onNone: () => empty(204),
      onSome: ({ key }) => HttpServerResponse.text(Redacted.value(key), { headers: noStore }),
    });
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

        return yield* handle(pending).pipe(Effect.orElseSucceed(() => empty(400)));
      }),
    );

  const routes = Layer.mergeAll(
    HttpRouter.add("GET", `${GPU_API}/next`, next),
    route("GET", "manifest", ({ started, job: { film, range } }) =>
      Effect.as(
        Deferred.succeed(started, undefined),
        HttpServerResponse.jsonUnsafe({ film, range }, { headers: noStore }),
      ),
    ),
    route("GET", "source/:index", source),
    route("GET", "caption/:index", caption),
    route("GET", "wait", ({ retired }) =>
      Deferred.await(retired).pipe(
        Effect.raceFirst(shutdown.signal),
        Effect.timeoutOption("20 seconds"),
        Effect.map((done) => empty(Option.isSome(done) ? 204 : 202)),
      ),
    ),
    route("POST", "result", receive),
    route("POST", "failed", ({ started, result }) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const failure = rendererFailure(request.headers["x-cutfac-failure"]);
        yield* Deferred.succeed(started, undefined);
        yield* Deferred.fail(result, failure);

        return empty(204);
      }),
    ),
  );

  return { routes, exporter: Layer.succeed(GpuFrameExporter, { render }) };
});
