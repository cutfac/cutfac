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
  Schema,
  Stdio,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";

import { gpuCompatibility, GpuInfo } from "../electron/gpuCompatibility.ts";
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
    url: `${origin}${GPU_API}/source/0?job=7`,
  };

  expect(gpuRequest(page, 1, job, 7)).toBe("job");
  expect(gpuRequest(page, 1, job, 8)).toBe("deny");
  expect(gpuRequest(page, 2, job, 7)).toBe("deny");
  expect(gpuRequest(page, 1, { ...job, initiatorOrigin: "http://localhost:5173" }, 7)).toBe("deny");
  expect(gpuRequest(page, 1, { ...job, resourceType: "script" }, 7)).toBe("deny");
  expect(gpuRequest(page, 1, { ...job, url: `${origin}/files/clip.mp4` }, 7)).toBe("deny");

  for (const path of ["next?job=7", "wait?job=7", "manifest", "manifest?job=7&job=8"]) {
    expect(gpuRequest(page, 1, { ...job, url: `${origin}${GPU_API}/${path}` }, 7)).toBe("deny");
  }

  const post = (path: string) => ({
    ...job,
    method: "POST",
    url: `${origin}${GPU_API}/${path}?job=7`,
  });

  expect(gpuRequest(page, 1, post("result"), 7)).toBe("job");
  expect(gpuRequest(page, 1, post("result"), 8)).toBe("deny");
  expect(gpuRequest(page, 1, post("failed"), 7)).toBe("deny");
  expect(gpuRequest(page, 1, post("complete"), 7)).toBe("deny");

  const dev = { origin, viteRoot: "/@fs/project/" };

  const script = {
    ...job,
    resourceType: "script" as const,
    url: `${origin}/@fs/project/src/gpuManifest.ts`,
  };

  expect(gpuRequest(page, 1, script, 7)).toBe("deny");
  expect(gpuRequest(dev, 1, script, 7)).toBe("asset");
  expect(gpuRequest(dev, 1, { ...script, url: `${origin}/@fs/elsewhere/src/file.ts` }, 7)).toBe(
    "deny",
  );
});

test("compatibility tracks device, driver and browser profile, not transient GPU diagnostics", () => {
  const device = { active: true, deviceId: 10, vendorId: 20, driverVersion: "1.0" };

  const fingerprint = (gpu = device, session = "one", profile = "a", processId = 1) =>
    gpuCompatibility(
      Schema.decodeUnknownSync(GpuInfo)({ gpuDevice: [gpu], processId }),
      profile.repeat(64),
      session,
    );

  expect(fingerprint(device, "two", "a", 2)).toBe(fingerprint());
  expect(fingerprint({ ...device, deviceId: 11 })).not.toBe(fingerprint());
  expect(fingerprint({ ...device, driverVersion: "1.1" })).not.toBe(fingerprint());
  expect(fingerprint(device, "one", "b")).not.toBe(fingerprint());
  const unknown = { ...device, deviceId: 0 };
  expect(fingerprint(unknown, "one")).not.toBe(fingerprint(unknown, "two"));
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
  const { render, compatibility } = Context.get(yield* Layer.build(exporter), GpuFrameExporter);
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

  const film: GpuFrameJob["film"] = {
    version: 1,
    width: 128,
    height: 128,
    fps: { num: 24000, den: 1001 },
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
  };

  const claim = Effect.gen(function* () {
    const next = yield* send(`${GPU_API}/next`, { headers: headers(token) });
    expect(next.status).toBe(200);
    const auth = headers(Redacted.make(yield* Effect.promise(() => next.text())));

    const get = (path: string, extra: Record<string, string> = {}) =>
      send(`${GPU_API}/${path}`, { headers: { ...auth, ...extra } });

    const result = (length = 5) =>
      send(`${GPU_API}/result?destination=clip.mp4`, {
        method: "POST",
        headers: { ...auth, "content-type": "video/mp4", "content-length": String(length) },
        body: "video",
      });

    const failed = (reason = "startup") =>
      send(`${GPU_API}/failed`, {
        method: "POST",
        headers: { ...auth, "x-cutfac-failure": reason },
      });

    const complete = (profile = "a".repeat(64)) =>
      send(`${GPU_API}/complete`, {
        method: "POST",
        headers: { ...auth, "x-cutfac-compatibility": profile },
      });

    return { get, result, failed, complete };
  });

  const probe = Effect.gen(function* () {
    const fiber = yield* Effect.forkScoped(compatibility(film));
    const request = yield* claim;
    const manifest = yield* jsonOf(yield* request.get("manifest"));

    return { ...request, fiber, manifest };
  });

  const ready = Effect.gen(function* () {
    const pending = yield* probe;
    expect((yield* pending.complete()).status).toBe(204);

    const job: GpuFrameJob = {
      destination: ".cache/frames.mp4",
      range: { from: 0, until: 2 },
      compatibility: yield* Fiber.join(pending.fiber),
      film,
      assets: new Map([
        ["clip.mp4", source],
        ["other.mp4", source],
      ]),
    };

    const start = Effect.gen(function* () {
      const fiber = yield* Effect.forkScoped(render(job));

      return { fiber, ...(yield* claim) };
    });

    return { start, send, job, ws };
  });

  return { probe, ready };
});

const ready = Effect.flatMap(bridge, (renderer) => renderer.ready);

it.live("preflight sends only encoder dimensions and rate, and fails closed without a device", () =>
  Effect.gen(function* () {
    const { probe } = yield* bridge;
    const pending = yield* probe;
    expect(pending.manifest).toEqual({ width: 128, height: 128, fps: 24000 / 1001 });
    expect((yield* pending.get("source/0")).status).toBe(404);
    expect((yield* pending.get("caption/0")).status).toBe(404);
    expect((yield* pending.result()).status).toBe(409);
    expect((yield* pending.complete("invalid")).status).toBe(400);
    expect((yield* pending.failed("device")).status).toBe(204);
    expect((yield* Effect.flip(Fiber.join(pending.fiber))).message).toContain("WebGPU");
  }),
);

it.effect("a stalled preflight expires and cannot return a late compatibility result", () =>
  Effect.gen(function* () {
    const { probe } = yield* bridge;
    const pending = yield* probe;
    yield* TestClock.adjust("1 minute");
    expect((yield* Effect.flip(Fiber.join(pending.fiber))).message).toContain("Restart Cutfac");
    expect((yield* pending.complete()).status).toBe(403);
  }),
);

it.live(
  "the private renderer sees only selected pinned media and writes only the job's output",
  () =>
    Effect.gen(function* () {
      const { start, send, job, ws } = yield* ready;
      const { fiber, get, result, complete } = yield* start;

      expect((yield* send(`${GPU_API}/next`, { headers: { host: "localhost" } })).status).toBe(403);
      expect((yield* get("manifest", { origin: "http://localhost:1234" })).status).toBe(403);
      expect(yield* jsonOf(yield* get("manifest"))).toEqual({ film: job.film, range: job.range });
      const part = yield* get("source/0", { range: "bytes=1-3" });

      expect(part.status).toBe(206);
      expect(part.headers.get("content-range")).toBe("bytes 1-3/10");
      expect(yield* Effect.promise(() => part.text())).toBe("123");
      expect((yield* get("source/1")).status).toBe(404);
      expect((yield* get("caption/0")).headers.get("content-type")).toBe("image/png");
      expect((yield* complete()).status).toBe(409);
      expect((yield* result(4)).status).toBe(400);
      expect((yield* result(6)).status).toBe(400);
      expect((yield* result()).status).toBe(204);
      expect((yield* result()).status).toBe(409);
      expect((yield* complete()).status).toBe(204);
      yield* Fiber.join(fiber);
      expect(yield* ws.readText(job.destination)).toBe("video");
      expect(yield* ws.readText("clip.mp4")).toBe("live media");
    }),
);

it.live("interrupting a GPU export revokes its uploads before the next job", () =>
  Effect.gen(function* () {
    const { start, job, ws } = yield* ready;
    const stopped = yield* start;
    yield* stopped.get("manifest");
    expect((yield* stopped.result()).status).toBe(204);
    yield* Fiber.interrupt(stopped.fiber);
    const next = yield* start;
    yield* next.get("manifest");

    expect((yield* stopped.result()).status).toBe(403);
    expect((yield* stopped.failed()).status).toBe(403);
    expect((yield* stopped.complete()).status).toBe(403);
    expect(yield* ws.exists(job.destination)).toBe(false);
    expect((yield* next.result()).status).toBe(204);
    expect((yield* next.complete()).status).toBe(204);
    yield* Fiber.join(next.fiber);
  }),
);

it.live(
  "a renderer crash before the manifest is read fails the export without writing a file",
  () =>
    Effect.gen(function* () {
      const { start, job, ws } = yield* ready;
      const { failed, fiber } = yield* start;

      expect((yield* failed()).status).toBe(204);
      expect((yield* Effect.flip(Fiber.join(fiber))).message).toContain("closed unexpectedly");
      expect(yield* ws.exists(job.destination)).toBe(false);
    }),
);

it.live("a changed live GPU profile prevents an uploaded segment from being committed", () =>
  Effect.gen(function* () {
    const { start, job, ws } = yield* ready;
    const pending = yield* start;
    yield* pending.get("manifest");
    expect((yield* pending.result()).status).toBe(204);
    expect((yield* pending.complete("b".repeat(64))).status).toBe(409);
    expect((yield* Effect.flip(Fiber.join(pending.fiber))).message).toContain(
      "compatibility changed",
    );
    expect(yield* ws.exists(job.destination)).toBe(false);
  }),
);

it.live("oversized GPU uploads and encoder size failures both request a smaller segment", () =>
  Effect.gen(function* () {
    const { start, ws, job } = yield* ready;
    const oversized = yield* start;
    yield* oversized.get("manifest");
    expect((yield* oversized.result(32 * 1024 * 1024 + 1)).status).toBe(413);
    const error = yield* Effect.flip(Fiber.join(oversized.fiber));
    expect(error.message).toBe("GPU segment exceeds the upload limit.");

    const encoder = yield* start;
    yield* encoder.get("manifest");
    expect((yield* encoder.failed("size")).status).toBe(204);
    expect((yield* Effect.flip(Fiber.join(encoder.fiber))).message).toBe(error.message);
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
