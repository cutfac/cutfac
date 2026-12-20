// Launches the parity page in its own hidden Electron window and drives it through CDP.
// @effect-diagnostics strictEffectProvide:off
import { Duration, Effect, FileSystem, Path, Schedule, Schema, Scope } from "effect";
import { HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { Socket } from "effect/socket";

import { connect } from "./composition-cdp.ts";

export interface PreviewFrame {
  readonly frame: number;
  readonly png: string;
  readonly kind: string;
  readonly ms: number;
}

export interface PlaybackSample {
  readonly t: number;
  readonly clock: number;
  readonly source: number | null;
  readonly overlay: number | null;
  readonly flash: boolean;
  readonly overlayFlash: boolean;
}

export interface VideoCallback {
  readonly now: number;
  readonly expectedDisplayTime: number;
  readonly mediaTime: number;
  readonly presentedFrames: number;
  readonly element: number;
}

export interface PlaybackResult {
  readonly samples: ReadonlyArray<PlaybackSample>;
  readonly callbacks: ReadonlyArray<VideoCallback>;
  readonly wav: string;
  readonly audioStart: number;
  readonly rafHz: number;
}

export interface ParityBrowser {
  readonly rasterizer: string;
  readonly frames: (
    itemId: string,
    frames: ReadonlyArray<number>,
    outDir: string,
  ) => Effect.Effect<ReadonlyArray<PreviewFrame>, ParityBrowserError>;
  readonly play: (
    itemId: string,
    seconds: number,
    outDir: string,
    options?: PlaybackOptions,
  ) => Effect.Effect<PlaybackResult, ParityBrowserError>;
}

export interface PlaybackOptions {
  readonly muted?: boolean;
}

export class ParityBrowserError extends Schema.TaggedError<ParityBrowserError>()(
  "ParityBrowserError",
  { message: Schema.String },
) {}

const failure = (message: string) => new ParityBrowserError({ message });

const labeled = (label: string) => (cause: { readonly message: string }) =>
  failure(`${label}: ${cause.message}`);

const required = <A>(
  value: A | undefined,
  message: string,
): Effect.Effect<A, ParityBrowserError> =>
  value === undefined ? Effect.fail(failure(message)) : Effect.succeed(value);

const PageFrame = Schema.Struct({
  png: Schema.String,
  kind: Schema.String,
  ms: Schema.Finite,
});

const PageSample = Schema.Struct({
  t: Schema.Finite,
  clock: Schema.Finite,
  source: Schema.NullOr(Schema.Finite),
  overlay: Schema.NullOr(Schema.Finite),
  flash: Schema.Boolean,
  overlayFlash: Schema.Boolean,
});

const PageCallback = Schema.Struct({
  now: Schema.Finite,
  expectedDisplayTime: Schema.Finite,
  mediaTime: Schema.Finite,
  presentedFrames: Schema.Finite,
  element: Schema.Finite,
});

const PagePlayback = Schema.Struct({
  samples: Schema.Array(PageSample),
  callbacks: Schema.Array(PageCallback),
  wavBase64: Schema.String,
  audioStart: Schema.Finite,
  rafHz: Schema.Finite,
});

const decodeFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(PageFrame));

const decodePlayback = Schema.decodeUnknownEffect(Schema.fromJsonString(PagePlayback));

const freePort = () => {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  probe.stop(true);

  return probe.port;
};

const stemOf = (itemId: string) => itemId.replaceAll("/", "-").replaceAll("\\", "-");

const PNG_PREFIX = "data:image/png;base64,";

export const openParityBrowser = (
  pageUrl: string,
): Effect.Effect<
  ParityBrowser,
  ParityBrowserError,
  | Scope.Scope
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | HttpClient.HttpClient
  | Socket.WebSocketConstructor
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const root = path.resolve(import.meta.dir, "..");

    const userData = yield* fs
      .makeTempDirectoryScoped({ prefix: "cutfac-parity-" })
      .pipe(Effect.mapError(labeled("Cannot create parity userData directory")));

    const binary = path.join(root, "node_modules", ".bin", "electron");
    const script = path.join(root, "tools", "render-parity-electron.mjs");
    const mode = process.env.CUTFAC_PARITY_SHOW === "1" ? "shown" : "hidden";

    const switches = [
      ...(process.env.CUTFAC_PARITY_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
      ...(process.env.CUTFAC_PARITY_FAKE_AUDIO === "1" ? ["--disable-audio-output"] : []),
    ];

    let cdpPort = freePort();

    while (cdpPort === 9222) cdpPort = freePort();

    yield* spawner
      .spawn(
        ChildProcess.make(
          binary,
          [
            script,
            "--url",
            pageUrl,
            "--port",
            String(cdpPort),
            "--user-data",
            userData,
            "--mode",
            mode,
            ...switches,
          ],
          {
            cwd: root,
            env: {},
            extendEnv: true,
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
            forceKillAfter: "2 seconds",
          },
        ),
      )
      .pipe(Effect.mapError(labeled("Cannot start parity Electron")));

    const attach = Effect.gen(function* () {
      const connection = yield* connect(cdpPort).pipe(
        Effect.mapError(labeled("Cannot connect to parity DevTools")),
      );

      const state = yield* connection
        .evaluate(
          'typeof window.cutfacParity === "object" && window.cutfacParity !== null ? "ready" : "wait"',
        )
        .pipe(Effect.orElseSucceed(() => "wait"));

      if (state !== "ready") return yield* failure("Parity page is not ready");

      return connection;
    });

    const { evaluate } = yield* attach.pipe(
      Effect.retry({ schedule: Schedule.spaced(Duration.millis(200)) }),
      Effect.timeoutOrElse({
        duration: "30 seconds",
        orElse: () =>
          Effect.fail(failure(`Parity page did not become ready at ${pageUrl} within 30s`)),
      }),
    );

    const ratio = yield* evaluate("String(devicePixelRatio)").pipe(
      Effect.mapError(labeled("Cannot read devicePixelRatio")),
    );

    if (ratio !== "1")
      return yield* failure(`Parity window has devicePixelRatio ${ratio ?? "unknown"}, expected 1`);

    const evaluateString = (label: string, expression: string) =>
      evaluate(expression).pipe(Effect.mapError(labeled(label)));

    const rasterizer = yield* required(
      yield* evaluateString("Cannot read rasterizer", "window.cutfacParity.rasterizer()"),
      "Parity page did not report a rasterizer",
    );

    const loadItem = (itemId: string) =>
      evaluateString(
        `Cannot load ${itemId}`,
        `window.cutfacParity.load(${JSON.stringify(itemId)}).then(() => "ok")`,
      ).pipe(Effect.asVoid);

    const frames: ParityBrowser["frames"] = (itemId, list, outDir) =>
      Effect.gen(function* () {
        const dir = path.resolve(outDir);
        const stem = stemOf(itemId);

        yield* fs
          .makeDirectory(dir, { recursive: true })
          .pipe(Effect.mapError(labeled(`Cannot create ${dir}`)));
        yield* loadItem(itemId);

        return yield* Effect.forEach(
          list,
          (frameIndex) =>
            Effect.gen(function* () {
              const text = yield* required(
                yield* evaluateString(
                  `Frame ${frameIndex}`,
                  `window.cutfacParity.frame(${frameIndex}).then((result) => JSON.stringify(result))`,
                ),
                `Frame ${frameIndex} returned nothing`,
              );

              const reply = yield* decodeFrame(text).pipe(
                Effect.mapError(labeled(`Cannot decode frame ${frameIndex}`)),
              );

              if (!reply.png.startsWith(PNG_PREFIX))
                return yield* failure(`Frame ${frameIndex} did not return a PNG data URL`);

              const bytes = Buffer.from(reply.png.slice(PNG_PREFIX.length), "base64");
              const file = path.join(dir, `${stem}-${frameIndex}.png`);

              yield* fs
                .writeFile(file, bytes)
                .pipe(Effect.mapError(labeled(`Cannot write ${file}`)));

              return {
                frame: frameIndex,
                png: file,
                kind: reply.kind,
                ms: reply.ms,
              } satisfies PreviewFrame;
            }),
          { concurrency: 1 },
        );
      });

    const play: ParityBrowser["play"] = (itemId, seconds, outDir, options) =>
      Effect.gen(function* () {
        const dir = path.resolve(outDir);
        const stem = stemOf(itemId);

        yield* fs
          .makeDirectory(dir, { recursive: true })
          .pipe(Effect.mapError(labeled(`Cannot create ${dir}`)));
        yield* loadItem(itemId);
        yield* evaluateString(
          `Cannot start playback for ${itemId}`,
          `(() => { window.__cutfacParityRun = null; window.cutfacParity.play(${seconds}, ${JSON.stringify(options ?? {})}).then((result) => { window.__cutfacParityRun = { ok: JSON.stringify(result) }; }, (error) => { window.__cutfacParityRun = { error: String(error && error.stack ? error.stack : error) }; }); return "started"; })()`,
        );

        const state = yield* Effect.gen(function* () {
          yield* Effect.sleep(Duration.millis(100));

          const value = yield* evaluateString(
            "Cannot poll playback",
            `(() => { const run = window.__cutfacParityRun; if (run === null || run === undefined) return "P"; return run.error !== undefined ? "E" : "D"; })()`,
          );

          return value ?? "P";
        }).pipe(
          Effect.repeat({ until: (value) => value !== "P" }),
          Effect.timeoutOrElse({
            duration: Duration.millis((seconds + 60) * 1000),
            orElse: () =>
              Effect.fail(failure(`Playback for ${itemId} did not finish within ${seconds + 60}s`)),
          }),
        );

        if (state === "E") {
          const message = yield* evaluateString(
            "Cannot read playback error",
            "String(window.__cutfacParityRun.error)",
          );

          return yield* failure(`Playback for ${itemId} failed: ${message ?? "unknown error"}`);
        }

        const text = yield* required(
          yield* evaluateString(
            "Cannot read playback result",
            "String(window.__cutfacParityRun.ok)",
          ),
          `Playback for ${itemId} returned nothing`,
        );

        const result = yield* decodePlayback(text).pipe(
          Effect.mapError(labeled(`Cannot decode playback for ${itemId}`)),
        );

        const bytes = Buffer.from(result.wavBase64, "base64");
        const wav = path.join(dir, `${stem}-audio.wav`);

        yield* fs.writeFile(wav, bytes).pipe(Effect.mapError(labeled(`Cannot write ${wav}`)));

        return {
          samples: result.samples,
          callbacks: result.callbacks,
          wav,
          audioStart: result.audioStart,
          rafHz: result.rafHz,
        } satisfies PlaybackResult;
      });

    return { rasterizer, frames, play };
  });
