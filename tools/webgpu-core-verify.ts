// Verifies the WebGPU preview compositor and H.264 MP4 export inside Electron via CDP.
// @effect-diagnostics strictEffectProvide:off
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Clock, Console, Duration, Effect, FileSystem, Path, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Socket } from "effect/socket";

import { ffmpeg, probeStreams } from "../src/core/media.ts";
import { connect } from "./composition-cdp.ts";

const USAGE =
  "Usage: bun tools/webgpu-core-verify.ts [--out path] [--frames n] [--fps n] [--width n] [--height n]";

const DEFAULT_OUT = "/tmp/cutfac-webgpu-verify.mp4";

class VerifyError extends Schema.TaggedError<VerifyError>()("VerifyError", {
  message: Schema.String,
}) {}

const failure = (message: string) => new VerifyError({ message });

const labeled = (label: string) => (cause: { readonly message: string }) =>
  failure(`${label}: ${cause.message}`);

interface CliOptions {
  readonly out: string;
  readonly frames: number;
  readonly fps: number;
  readonly width: number;
  readonly height: number;
}

const AdapterSummary = Schema.Struct({
  vendor: Schema.String,
  architecture: Schema.String,
  device: Schema.String,
  description: Schema.String,
  isFallbackAdapter: Schema.Boolean,
});

const VerifyResult = Schema.Struct({
  adapter: AdapterSummary,
  previewBench: Schema.Struct({
    frames: Schema.Finite,
    totalMs: Schema.Finite,
    avgRenderMs: Schema.Finite,
  }),
  pixelCheck: Schema.Struct({
    centerRgba: Schema.Array(Schema.Finite),
    cornerRgba: Schema.Array(Schema.Finite),
    nonBlackRatio: Schema.Finite,
    lumaStdDev: Schema.Finite,
    passed: Schema.Boolean,
  }),
  previewIntegration: Schema.Struct({
    backend: Schema.String,
    passed: Schema.Boolean,
    centerRgba: Schema.Array(Schema.Finite),
  }),
  exportStats: Schema.Struct({
    framesEncoded: Schema.Finite,
    totalRenderMs: Schema.Finite,
    totalEncodeMs: Schema.Finite,
    avgRenderMs: Schema.Finite,
    exportFps: Schema.Finite,
    byteLength: Schema.Finite,
    codec: Schema.String,
    adapter: AdapterSummary,
  }),
  mp4Base64: Schema.String,
});

const decodeVerifyResult = Schema.decodeEffect(Schema.fromJsonString(VerifyResult));

const RunState = Schema.Struct({
  state: Schema.Literals(["pending", "done", "error"]),
  value: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});

const decodeRunState = Schema.decodeEffect(Schema.fromJsonString(RunState));

const boundedInteger = (flag: string, raw: string, minimum: number, maximum: number) =>
  Schema.decodeEffect(
    Schema.FiniteFromString.check(Schema.isInt(), Schema.isBetween({ minimum, maximum })),
  )(raw).pipe(
    Effect.mapError(() => failure(`Bad ${flag} ${raw}: expected an integer ${minimum}-${maximum}`)),
  );

const parseArgv = Effect.fnUntraced(function* (
  argv: ReadonlyArray<string>,
): Effect.fn.Return<CliOptions, VerifyError> {
  const flags = new Map<string, string>();

  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index] ?? "";

    if (
      flag !== "--out" &&
      flag !== "--frames" &&
      flag !== "--fps" &&
      flag !== "--width" &&
      flag !== "--height"
    )
      return yield* failure(`Unknown option ${flag}\n${USAGE}`);
    const value = argv[index + 1];

    if (value === undefined || value.length === 0)
      return yield* failure(`${flag} requires a value\n${USAGE}`);
    flags.set(flag, value);
    index += 1;
  }

  const number = (flag: string, fallback: number, minimum: number, maximum: number) => {
    const raw = flags.get(flag);

    return raw === undefined
      ? Effect.succeed(fallback)
      : boundedInteger(flag, raw, minimum, maximum);
  };

  return {
    out: flags.get("--out") ?? DEFAULT_OUT,
    frames: yield* number("--frames", 60, 1, 10_000),
    fps: yield* number("--fps", 30, 1, 240),
    width: yield* number("--width", 1920, 1, 4096),
    height: yield* number("--height", 1080, 1, 4096),
  };
});

const freePort = (avoid: ReadonlySet<number>) =>
  Effect.gen(function* () {
    for (;;) {
      const port = yield* Effect.sync(() => {
        const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
        const allocated = probe.port;

        probe.stop(true);

        return allocated;
      });

      if (port !== 9222 && !avoid.has(port)) return port;
    }
  });

const spawnChild = (command: string, args: ReadonlyArray<string>, cwd: string, label: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    return yield* spawner
      .spawn(
        ChildProcess.make(command, args, {
          cwd,
          extendEnv: true,
          forceKillAfter: "2 seconds",
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        }),
      )
      .pipe(Effect.mapError(labeled(label)));
  });

const waitForHttp = Effect.fnUntraced(function* (
  label: string,
  url: string,
  handle: ChildProcessSpawner.ChildProcessHandle,
  timeoutMs: number,
) {
  const client = yield* HttpClient.HttpClient;
  const started = yield* Clock.currentTimeMillis;

  for (;;) {
    if (!(yield* handle.isRunning)) {
      const code = yield* handle.exitCode.pipe(
        Effect.match({ onFailure: () => 1, onSuccess: Number }),
      );

      return yield* failure(`${label} exited with code ${code} before serving ${url}`);
    }

    const ok = yield* client.get(url).pipe(
      Effect.map((response) => response.status === 200),
      Effect.timeoutOrElse({
        duration: "2 seconds",
        orElse: () => Effect.succeed(false),
      }),
      Effect.orElseSucceed(() => false),
    );

    if (ok) return;
    if ((yield* Clock.currentTimeMillis) - started > timeoutMs)
      return yield* failure(`${label} did not answer ${url} within ${timeoutMs}ms`);
    yield* Effect.sleep("100 millis");
  }
});

const adapterLabel = (adapter: typeof AdapterSummary.Type): string => {
  const label =
    [adapter.vendor, adapter.architecture, adapter.device]
      .filter((part) => part.length > 0)
      .join(" / ") || "unknown adapter";

  if (adapter.description.length > 0) return `${label} (${adapter.description})`;
  return `${label}${adapter.isFallbackAdapter ? " [fallback]" : ""}`;
};

interface FrameStats {
  readonly nonBlackRatio: number;
  readonly lumaStdDev: number;
  readonly centerRgba: ReadonlyArray<number>;
}

const frameStats = (bytes: Uint8Array, width: number, height: number): FrameStats => {
  const pixelCount = width * height;
  let nonBlack = 0;
  let lumaSum = 0;
  let lumaSquareSum = 0;

  for (let offset = 0; offset + 2 < bytes.length; offset += 3) {
    const red = bytes[offset] ?? 0;
    const green = bytes[offset + 1] ?? 0;
    const blue = bytes[offset + 2] ?? 0;
    const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;

    if (red > 12 || green > 12 || blue > 12) nonBlack++;
    lumaSum += luma;
    lumaSquareSum += luma * luma;
  }

  const mean = lumaSum / pixelCount;
  const lumaStdDev = Math.sqrt(Math.max(0, lumaSquareSum / pixelCount - mean * mean));
  const centerOffset = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 3;

  return {
    nonBlackRatio: nonBlack / pixelCount,
    lumaStdDev,
    centerRgba: [
      bytes[centerOffset] ?? 0,
      bytes[centerOffset + 1] ?? 0,
      bytes[centerOffset + 2] ?? 0,
      255,
    ],
  };
};

const run = Effect.fn("webgpuCoreVerify.run")(function* (argv: ReadonlyArray<string>) {
  const options = yield* parseArgv(argv);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dir, "..");
  const outPath = path.resolve(options.out);

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const userData = yield* Effect.acquireRelease(
        fs
          .makeTempDirectory({ prefix: "cutfac-webgpu-verify-" })
          .pipe(Effect.mapError(labeled("Cannot create a temporary Electron profile"))),
        (directory) => Effect.ignore(fs.remove(directory, { recursive: true, force: true })),
      );
      const vitePort = yield* freePort(new Set());
      const cdpPort = yield* freePort(new Set([vitePort]));
      const pageUrl = `http://127.0.0.1:${vitePort}/webgpu-verify.html`;
      const vite = yield* spawnChild(
        path.join(root, "node_modules/.bin/vite"),
        ["--host", "127.0.0.1", "--port", String(vitePort), "--strictPort"],
        root,
        "Cannot start Vite",
      );

      yield* waitForHttp("Vite", pageUrl, vite, 15_000);

      const result = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* spawnChild(
            path.join(root, "node_modules/.bin/electron"),
            [
              path.join(root, "tools/render-parity-electron.mjs"),
              "--url",
              pageUrl,
              "--port",
              String(cdpPort),
              "--user-data",
              userData,
              "--mode",
              "hidden",
            ],
            root,
            "Cannot start Electron",
          );

          const attach = Effect.gen(function* () {
            const connection = yield* connect(cdpPort, (candidate) =>
              candidate.url.includes("webgpu-verify.html"),
            ).pipe(Effect.mapError(labeled("Cannot connect to WebGPU verify DevTools")));
            const state = yield* connection
              .evaluate('Boolean(window.cutfacWebGpuVerify) ? "ready" : "wait"')
              .pipe(Effect.orElseSucceed(() => "wait"));

            if (state !== "ready") return yield* failure("WebGPU verify page is not ready");
            return connection;
          });
          const connection = yield* attach.pipe(
            Effect.retry({ schedule: Schedule.spaced(Duration.millis(200)) }),
            Effect.timeoutOrElse({
              duration: "30 seconds",
              orElse: () => Effect.fail(failure("WebGPU verify page was not ready within 30s")),
            }),
          );
          const runOptions = JSON.stringify({
            width: options.width,
            height: options.height,
            frames: options.frames,
            fps: options.fps,
          });

          yield* connection
            .evaluate(`(window.cutfacWebGpuVerify.start(${runOptions}), "started")`)
            .pipe(
              Effect.mapError(labeled("Cannot start WebGPU verification")),
              Effect.timeoutOrElse({
                duration: "10 seconds",
                orElse: () => Effect.fail(failure("WebGPU verification did not start within 10s")),
              }),
            );

          for (;;) {
            const stateText = yield* connection
              .evaluate("window.cutfacWebGpuVerify.poll()")
              .pipe(Effect.mapError(labeled("Cannot poll WebGPU verification")));

            if (stateText === undefined)
              return yield* failure("WebGPU verify poll returned nothing");
            const state = yield* decodeRunState(stateText).pipe(
              Effect.mapError(labeled("Cannot decode WebGPU verify state")),
            );

            if (state.state === "done") {
              if (state.value === undefined)
                return yield* failure("WebGPU verify finished without a result");
              return yield* decodeVerifyResult(state.value).pipe(
                Effect.mapError(labeled("Cannot decode WebGPU verify result")),
              );
            }

            if (state.state === "error")
              return yield* failure(`WebGPU verify failed: ${state.error ?? "unknown error"}`);
            yield* Effect.sleep("100 millis");
          }
        }),
      ).pipe(
        Effect.timeoutOrElse({
          duration: "120 seconds",
          orElse: () => Effect.fail(failure("WebGPU verify run did not finish within 120s")),
        }),
      );
      const mp4Bytes = Buffer.from(result.mp4Base64, "base64");

      yield* fs
        .makeDirectory(path.dirname(outPath), { recursive: true })
        .pipe(Effect.mapError(labeled(`Cannot create the folder for ${outPath}`)));
      yield* fs
        .writeFile(outPath, mp4Bytes)
        .pipe(Effect.mapError(labeled(`Cannot write ${outPath}`)));

      const midFrame = Math.floor(options.frames / 2);
      const rawPath = path.join(userData, "verify-frame.rgb");

      yield* ffmpeg([
        "-i",
        outPath,
        "-vf",
        `select='eq(n,${midFrame})',format=rgb24`,
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        rawPath,
      ]).pipe(
        Effect.mapError(labeled("Cannot decode an exported frame with ffmpeg")),
        Effect.timeoutOrElse({
          duration: "60 seconds",
          orElse: () => Effect.fail(failure("ffmpeg frame decode did not finish within 60s")),
        }),
      );

      const raw = yield* fs
        .readFile(rawPath)
        .pipe(Effect.mapError(labeled("Cannot read the decoded frame")));
      const expectedBytes = options.width * options.height * 3;

      if (raw.length !== expectedBytes)
        return yield* failure(
          `Decoded frame is ${raw.length} bytes, expected ${expectedBytes} (${options.width}x${options.height} rgb24)`,
        );
      const decoded = frameStats(raw, options.width, options.height);
      const probe = yield* probeStreams(outPath).pipe(
        Effect.mapError(labeled("Cannot probe the exported MP4 with ffprobe")),
        Effect.timeoutOrElse({
          duration: "30 seconds",
          orElse: () => Effect.fail(failure("ffprobe did not finish within 30s")),
        }),
      );
      const video = probe.streams?.find((stream) => stream.codec_type === "video");
      const failures: string[] = [];

      if (result.pixelCheck.passed !== true)
        failures.push("preview pixel verification did not pass");
      if (result.previewIntegration.backend !== "webgpu")
        failures.push(
          `CompositionGpuSurface backend ${result.previewIntegration.backend} !== webgpu`,
        );
      if (result.previewIntegration.passed !== true)
        failures.push("CompositionGpuSurface render/dispose persistence check did not pass");

      if (video === undefined) {
        failures.push("ffprobe found no video stream");
      } else {
        if (video.codec_name !== "h264")
          failures.push(`codec_name ${video.codec_name ?? "missing"} !== h264`);
        if (video.width !== options.width || video.height !== options.height)
          failures.push(
            `video dimensions ${video.width ?? "?"}x${video.height ?? "?"} !== ${options.width}x${options.height}`,
          );
        if (Number(video.nb_frames) !== options.frames)
          failures.push(`nb_frames ${video.nb_frames ?? "missing"} !== ${options.frames}`);
      }

      const duration = Number(video?.duration ?? probe.format?.duration ?? Number.NaN);
      const expectedDuration = options.frames / options.fps;

      if (
        !Number.isFinite(duration) ||
        duration < expectedDuration - 0.2 ||
        duration > expectedDuration + 0.2
      )
        failures.push(
          `duration ${duration} outside [${(expectedDuration - 0.2).toFixed(3)}, ${(expectedDuration + 0.2).toFixed(3)}]`,
        );
      if (result.exportStats.byteLength <= 10_000)
        failures.push(`exportStats.byteLength ${result.exportStats.byteLength} <= 10000`);
      if (decoded.nonBlackRatio <= 0.3)
        failures.push(`decoded frame nonBlackRatio ${decoded.nonBlackRatio.toFixed(3)} <= 0.3`);
      if (decoded.lumaStdDev <= 10)
        failures.push(`decoded frame lumaStdDev ${decoded.lumaStdDev.toFixed(2)} <= 10`);

      const { adapter, previewBench, pixelCheck, previewIntegration, exportStats } = result;
      const streamSummary =
        video === undefined
          ? "missing"
          : `${video.codec_name ?? "?"} ${video.width ?? "?"}x${video.height ?? "?"} ${video.nb_frames ?? "?"} frames avg_rate=${video.avg_frame_rate ?? "?"} duration=${video.duration ?? "?"}s`;
      const report = [
        "WebGPU core verification",
        `  GPU adapter    : ${adapterLabel(adapter)}`,
        `  Preview bench  : ${previewBench.frames} frames in ${previewBench.totalMs.toFixed(2)} ms (${previewBench.avgRenderMs.toFixed(2)} ms/frame)`,
        `  Pixel check    : ${pixelCheck.passed ? "PASS" : "FAIL"} | nonBlackRatio=${pixelCheck.nonBlackRatio.toFixed(3)} lumaStdDev=${pixelCheck.lumaStdDev.toFixed(2)} center=[${pixelCheck.centerRgba.join(",")}] corner=[${pixelCheck.cornerRgba.join(",")}]`,
        `  Preview surface: ${previewIntegration.backend} | integration=${previewIntegration.passed ? "PASS" : "FAIL"} | center=[${previewIntegration.centerRgba.join(",")}]`,
        `  MP4 export     : ${exportStats.framesEncoded} frames | codec=${exportStats.codec} | ${exportStats.byteLength} bytes | ${exportStats.exportFps.toFixed(1)} fps | render avg ${exportStats.avgRenderMs.toFixed(2)} ms/frame`,
        `  Decoded frame  : nonBlackRatio=${decoded.nonBlackRatio.toFixed(3)} lumaStdDev=${decoded.lumaStdDev.toFixed(2)} center=[${decoded.centerRgba.join(",")}]`,
        `  ffprobe stream : ${streamSummary}`,
        `  ffprobe format : duration=${probe.format?.duration ?? "?"}s`,
        `  Output MP4     : ${outPath} (${mp4Bytes.byteLength} bytes)`,
      ];

      yield* Console.log(report.join("\n"));

      if (failures.length > 0) {
        yield* Console.error(`  Result         : FAIL (${failures.length} failing checks)`);

        for (const item of failures) yield* Console.error(`    - ${item}`);
        return yield* failure(`${failures.length} verification check(s) failed`);
      }

      yield* Console.log("  Result         : PASS");
      return 0;
    }),
  );
});

BunRuntime.runMain(
  run(Bun.argv.slice(2)).pipe(
    Effect.catchTag("VerifyError", (error) =>
      Effect.andThen(Console.error(error.message), Effect.fail(error)),
    ),
    Effect.provide([
      BunServices.layer,
      FetchHttpClient.layer,
      Socket.layerWebSocketConstructorGlobal,
    ]),
  ),
  { disableErrorReporting: true },
);
