import { Effect, Option, Schema } from "effect";
import { BrowserWindow } from "electron";

import { readRender } from "../src/core/renderState.ts";
import { Workspace } from "../src/core/workspace.ts";
import { analyzePlayback, Playback } from "../web/src/webgpu-milestone3-verify/playback-metrics.ts";
import { failure } from "./render-parity-error.ts";
import { Adapter, mode, report, runDesktop, watchRenderer } from "./webgpu-desktop-electron.ts";
import {
  expectWork,
  finish,
  live,
  postBoard,
  receipt,
  startExport,
} from "./webgpu-desktop-render.ts";
import { film, itemId, partial, samples } from "./webgpu-milestone3-fixture.ts";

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

  if (mode === "--playback") {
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

const download = Effect.fn("milestone3.download")(function* (
  url: string,
  revision: string,
  renderer: Effect.Success<ReturnType<typeof watchRenderer>>,
) {
  const ws = yield* Workspace;
  yield* report("Unpublished GPU film: POST /api/item/composition/download (board route)");

  const [running, { file }] = yield* Effect.all(
    [
      renderer.first.pipe(Effect.andThen(readRender(itemId))),
      postBoard(
        url,
        itemId,
        "composition/download",
        { revision, focus: 36 },
        Schema.Struct({ file: Schema.NullOr(Schema.String) }),
      ),
    ],
    { concurrency: 2 },
  );

  if (!file || Option.isNone(running)) return yield* failure("Missing download or render receipt");
  yield* ws.writeText(".check/download", file);

  return running.value;
});

const run = Effect.fn("milestone3.run")(function* (url: string) {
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

  const { revision, published } = yield* live(url, itemId);

  if (published) return yield* failure("Expected an unpublished film");
  yield* capture(board, url);

  if (mode === "--playback") return;

  const renderer = yield* watchRenderer(url);

  for (const range of [undefined, partial]) {
    const label = range ? "partial" : "full";
    const before = yield* renderer.snapshot;

    const output = range
      ? `review/ranges/${revision}-${range.from}-${range.until}.mp4`
      : film.output;

    const start =
      !range && mode === "--dev"
        ? yield* download(url, revision, renderer)
        : yield* startExport(url, itemId, revision, 36, range);

    yield* receipt(label, start, itemId, revision, output);

    const frames = range ? range.until - range.from : 72;
    // The partial contains all of [39,42) in Orbit or [18,39) in the color charts.
    const reused = range ? (mode === "--color" ? 21 : 3) : 0;
    const result = yield* finish(label, start, frames, "90 seconds");
    yield* expectWork(label, result, frames - reused, reused, true);

    const { windows, loads, uploads, manifests } = yield* renderer.snapshot;
    const fresh = range ? 2 : mode === "--color" ? 3 : 5;

    if (!loads) return yield* failure("Missing production hidden renderer load");

    if (uploads - before.uploads !== fresh || manifests - before.manifests !== fresh + 1)
      return yield* failure(`${label}: expected one production preflight and ${fresh} GPU uploads`);

    yield* report(`${label}: production hidden renderer windows ${windows}, page loads ${loads}`);
    const current = yield* live(url, itemId);

    if (!current.published || current.revision !== revision)
      return yield* failure("Wrong or missing published master");
  }
});

runDesktop(run);
