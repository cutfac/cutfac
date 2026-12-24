import { expect, test } from "bun:test";

import { BunHttpPlatform } from "@effect/platform-bun";
import {
  ConfigProvider,
  Context,
  Effect,
  Fiber,
  Layer,
  Option,
  Redacted,
  Stdio,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";

import { gpuRequest } from "../electron/gpuRequests.ts";
import { newUuid } from "../src/core/crypto.ts";
import { GpuFrameExporter, type GpuFrameJob } from "../src/core/gpuFrameExporter.ts";
import { Workspace } from "../src/core/workspace.ts";
import { GPU_API, GPU_STDIN } from "../src/gpuProtocol.ts";
import { fileRoutes } from "../src/server/files.ts";
import { desktopGpuToken, gpuLayers } from "../src/server/gpu.ts";
import { testEffect } from "./effect.ts";
import { jsonOf, workspaceRoutes } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("gpu"), BunHttpPlatform.layer));

const handshake = testEffect(Stdio.layerTest({ stdin: Stream.never }));

const readHandshake = (env: Record<string, string>) =>
  desktopGpuToken("127.0.0.1").pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
  );

handshake.effect("a missing desktop handshake reports a restart, not the plain CLI fallback", () =>
  Effect.gen(function* () {
    expect(Option.isNone(yield* readHandshake({}))).toBe(true);
    const requested = readHandshake({ [GPU_STDIN]: "1" });
    const pending = yield* Effect.forkScoped(requested, { startImmediately: true });
    yield* TestClock.adjust("5 seconds");
    const expired = yield* Effect.flip(Fiber.join(pending));
    expect(expired.message).toContain("Restart Cutfac");

    const stdio = yield* Stdio.Stdio;

    const malformed = yield* requested.pipe(
      Effect.provideService(Stdio.Stdio, {
        ...stdio,
        stdin: Stream.make(new TextEncoder().encode("not a handshake\n")),
      }),
      Effect.flip,
    );

    expect(malformed.message).toBe(expired.message);
  }),
);

test("the hidden session authorizes only the current page's job fetches, not scripts or other windows", () => {
  const origin = "http://127.0.0.1:4317";
  const page = { origin };

  const job = {
    webContentsId: 1,
    initiatorOrigin: origin,
    method: "GET",
    resourceType: "xhr" as const,
    url: `${origin}${GPU_API}/source/0`,
  };

  expect(gpuRequest(page, 1, job)).toBe("job");
  expect(gpuRequest(page, 2, job)).toBe("deny");
  expect(gpuRequest(page, 1, { ...job, initiatorOrigin: "http://localhost:5173" })).toBe("deny");
  expect(gpuRequest(page, 1, { ...job, resourceType: "script" })).toBe("deny");
  expect(gpuRequest(page, 1, { ...job, url: `${origin}${GPU_API}/next` })).toBe("deny");
  expect(gpuRequest(page, 1, { ...job, url: `${origin}/files/clip.mp4` })).toBe("deny");

  const dev = { origin, viteRoot: "/@fs/project/" };

  const script = {
    ...job,
    resourceType: "script" as const,
    url: `${origin}/@fs/project/src/gpuManifest.ts`,
  };

  expect(gpuRequest(page, 1, script)).toBe("deny");
  expect(gpuRequest(dev, 1, script)).toBe("asset");
  expect(gpuRequest(dev, 1, { ...script, url: `${origin}/@fs/elsewhere/src/file.ts` })).toBe(
    "deny",
  );
});

const headers = (key: Redacted.Redacted<string>) => ({
  host: "localhost",
  authorization: `Bearer ${Redacted.value(key)}`,
});

const bridge = Effect.gen(function* () {
  const ws = yield* Workspace;
  const token = Redacted.make(yield* newUuid);
  const { routes, exporter } = yield* gpuLayers(token);
  const { send } = yield* workspaceRoutes(routes);
  const { render } = Context.get(yield* Layer.build(exporter), GpuFrameExporter);
  const pin = ".cache/pinned.mp4";
  yield* ws.writeText(pin, "0123456789");
  yield* ws.writeText("clip.mp4", "live media");

  const source = {
    path: yield* ws.regularFile(pin),
    digest: yield* ws.digest(pin),
    duration: 1,
    start: 0,
    audio: false,
  };

  const job: GpuFrameJob = {
    destination: ".cache/frames.mp4",
    range: { from: 0, until: 2 },
    film: {
      version: 1,
      width: 128,
      height: 128,
      fps: { num: 24, den: 1 },
      output: "film.mp4",
      scenes: [
        {
          id: "shown",
          frames: 2,
          background: "#000000",
          video: { src: "clip.mp4" },
          layers: [{ id: "a", kind: "text", x: 0, y: 0, size: 16, color: "#ffffff", text: "Hi" }],
        },
        {
          id: "elsewhere",
          frames: 2,
          background: "#000000",
          video: { src: "other.mp4" },
          layers: [],
        },
      ],
    },
    assets: new Map([
      ["clip.mp4", source],
      ["other.mp4", source],
    ]),
  };

  const start = Effect.gen(function* () {
    const fiber = yield* Effect.forkScoped(render(job));
    const next = yield* send(`${GPU_API}/next`, { headers: headers(token) });
    expect(next.status).toBe(200);
    const auth = headers(Redacted.make(yield* Effect.promise(() => next.text())));

    const get = (path: string, extra: Record<string, string> = {}) =>
      send(`${GPU_API}/${path}`, { headers: { ...auth, ...extra } });

    const result = send(`${GPU_API}/result?destination=clip.mp4`, {
      method: "POST",
      headers: { ...auth, "content-type": "video/mp4", "content-length": "5" },
      body: "video",
    });

    const failed = send(`${GPU_API}/failed`, {
      method: "POST",
      headers: { ...auth, "x-cutfac-failure": "startup" },
    });

    return { fiber, get, result, failed };
  });

  return { start, send, job, ws };
});

it.live(
  "the private renderer sees only selected pinned media and writes only the job's output",
  () =>
    Effect.gen(function* () {
      const { start, send, job, ws } = yield* bridge;
      const { fiber, get, result } = yield* start;

      expect((yield* send(`${GPU_API}/next`, { headers: { host: "localhost" } })).status).toBe(403);
      expect((yield* get("manifest", { origin: "http://localhost:1234" })).status).toBe(403);
      expect(yield* jsonOf(yield* get("manifest"))).toEqual({ film: job.film, range: job.range });
      const part = yield* get("source/0", { range: "bytes=1-3" });

      expect(part.status).toBe(206);
      expect(part.headers.get("content-range")).toBe("bytes 1-3/10");
      expect(yield* Effect.promise(() => part.text())).toBe("123");
      expect((yield* get("source/1")).status).toBe(404);
      expect((yield* get("caption/0")).headers.get("content-type")).toBe("image/png");
      expect((yield* result).status).toBe(204);
      yield* Fiber.join(fiber);
      expect(yield* ws.readText(job.destination)).toBe("video");
      expect(yield* ws.readText("clip.mp4")).toBe("live media");
    }),
);

it.live("interrupting a GPU export revokes its uploads before the next job", () =>
  Effect.gen(function* () {
    const { start, job, ws } = yield* bridge;
    const stopped = yield* start;
    yield* stopped.get("manifest");
    yield* Fiber.interrupt(stopped.fiber);
    const next = yield* start;
    yield* next.get("manifest");

    expect((yield* stopped.result).status).toBe(403);
    expect(yield* ws.exists(job.destination)).toBe(false);
    expect((yield* next.result).status).toBe(204);
    yield* Fiber.join(next.fiber);
  }),
);

it.live(
  "a renderer crash before the manifest is read fails the export without writing a file",
  () =>
    Effect.gen(function* () {
      const { start, job, ws } = yield* bridge;
      const { failed, fiber } = yield* start;

      expect((yield* failed).status).toBe(204);
      expect((yield* Effect.flip(Fiber.join(fiber))).message).toContain("closed unexpectedly");
      expect(yield* ws.exists(job.destination)).toBe(false);
    }),
);

it.live("workspace preview serves both self-contained model formats through the file guard", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { send } = yield* workspaceRoutes(fileRoutes);
    yield* ws.writeText("model.glb", "glTF");
    yield* ws.writeText("model.gltf", "{}");

    expect((yield* send("/files/model.glb")).headers.get("content-type")).toBe("model/gltf-binary");
    expect((yield* send("/files/model.gltf")).headers.get("content-type")).toBe("model/gltf+json");
    expect((yield* send("/files/..%2Fother.glb")).status).toBe(403);
  }),
);
