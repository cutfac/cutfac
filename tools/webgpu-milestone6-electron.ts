import { Effect, Ref, Schema } from "effect";
import { app, BrowserWindow, session } from "electron";

import { isGpuWindow } from "../electron/gpuRenderer.ts";
import { Composition, totalFrames } from "../src/core/composition.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure } from "./render-parity-error.ts";
import { Adapter, mode, report, runDesktop, watchRenderer } from "./webgpu-desktop-electron.ts";
import { finish, live, receipt, startExport } from "./webgpu-desktop-render.ts";
import { film, itemId, partial, samples } from "./webgpu-milestone6-fixture.ts";

const baseline = mode === "--baseline";

const prefix = "data:image/png;base64,";

const sameFilm = Schema.toEquivalence(Composition);

const Truth = Schema.fromJsonString(
  Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).check(
    Schema.isBetweenLength(totalFrames(film), totalFrames(film)),
  ),
);

const Result = Schema.Struct({
  adapter: Adapter,
  lines: Schema.Array(Schema.String),
  errors: Schema.Array(Schema.String),
  captures: Schema.Array(
    Schema.Struct({
      index: Schema.Int,
      png: Schema.String.check(Schema.isStartingWith(prefix), Schema.isMaxLength(1_500_000)),
    }),
  ).check(Schema.isMaxLength(samples.length)),
});

const clean = (text: string) =>
  text
    .slice(0, 500)
    .replace(/[^\p{L}\p{N}\p{P}\p{S} ]/gu, " ")
    .replace(/(?:https?:|file:|data:|blob:|\/(?:private|Users|var|tmp)\/)\S*/giu, "[redacted]")
    .replace(/[\w+/=-]{64,}/gu, "[redacted]");

const shownLines = 64;

const diagnostics = Effect.fn("milestone6.diagnostics")(function* (
  label: string,
  lines: readonly string[],
) {
  for (const text of lines.slice(0, shownLines)) yield* report(`${label}: ${clean(text)}`);

  if (lines.length > shownLines)
    yield* report(`${label}: ${lines.length - shownLines} more omitted`);
});

const empty = { peak: 0, sampled: 0, last: 0, count: 0 };

function observe(previous: typeof empty, process?: Electron.ProcessMetric) {
  if (!process) return previous;
  const { workingSetSize, peakWorkingSetSize } = process.memory;

  return {
    peak: Math.max(previous.peak, peakWorkingSetSize || 0),
    sampled: Math.max(previous.sampled, workingSetSize),
    last: workingSetSize,
    count: previous.count + 1,
  };
}

const measure = Effect.fn("milestone6.measure")(function* <A, E, R>(
  label: string,
  work: Effect.Effect<A, E, R>,
  preview?: BrowserWindow,
) {
  const memory = yield* Ref.make({ renderer: empty, gpu: empty });

  const sample = Ref.update(memory, (state) => {
    const window = preview ?? BrowserWindow.getAllWindows().find(isGpuWindow);
    const pid = window && !window.isDestroyed() ? window.webContents.getOSProcessId() : 0;
    const metrics = app.getAppMetrics();

    return {
      renderer: observe(
        state.renderer,
        metrics.find((entry) => pid > 0 && entry.pid === pid),
      ),
      gpu: observe(
        state.gpu,
        metrics.find((entry) => entry.type === "GPU"),
      ),
    };
  });

  yield* sample;
  yield* Effect.sleep("250 millis").pipe(Effect.andThen(sample), Effect.forever, Effect.forkScoped);

  const summary = Effect.gen(function* () {
    yield* sample;

    for (const [kind, value] of Object.entries(yield* Ref.get(memory))) {
      const { peak, sampled, last, count } = value;
      yield* report(
        `${label} ${kind} process working set (KiB): lifetime peak ${peak || "n/a"}, sampled max ${sampled || "n/a"}, last in-use ${last || "n/a"} (${count} samples)`,
      );
    }
  });

  return yield* work.pipe(Effect.ensuring(summary));
}, Effect.scoped);

function hidden(url: string) {
  const isolated = session.fromPartition("cutfac-m6-preview", { cache: false });
  isolated.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  isolated.webRequest.onBeforeRequest((details, answer) => {
    const local = details.url.startsWith(url) || /^(?:blob:|data:)/u.test(details.url);
    answer({ cancel: !local });
  });

  const board = new BrowserWindow({
    width: film.width,
    height: film.height,
    show: false,
    focusable: false,
    skipTaskbar: true,
    webPreferences: {
      session: isolated,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      disableDialogs: true,
      devTools: false,
    },
  });

  board.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  return board;
}

const preview = Effect.fn("milestone6.preview")(function* (url: string) {
  const ws = yield* Workspace;

  const truth = yield* ws.readText(".check/truth.json").pipe(
    Effect.flatMap(Schema.decodeEffect(Truth)),
    Effect.mapError(() => failure("Invalid fixture truth")),
  );

  const board = yield* Effect.acquireRelease(
    Effect.sync(() => hidden(url)),
    (window) => Effect.sync(() => window.destroy()),
  );

  const page = `${url}webgpu-milestone6-verify.html`;
  yield* Effect.tryPromise({
    try: () => board.loadURL(page),
    catch: () => failure("Could not load the isolated preview"),
  });

  if (board.isVisible() || board.isFocusable() || board.webContents.getURL() !== page)
    return yield* failure("Expected a hidden isolated preview");

  const args = JSON.stringify([itemId, truth, samples, baseline]);

  const evaluate = Effect.tryPromise({
    try: () => board.webContents.executeJavaScript(`window.cutfacMilestone6(...${args})`),
    catch: () => failure("Preview benchmark failed in the renderer"),
  });

  const { adapter, lines, errors, captures } = yield* measure("preview", evaluate, board).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Result, { onExcessProperty: "error" })),
    Effect.catchTag("SchemaError", () =>
      Effect.fail(failure("Expected a non-fallback Metal adapter and valid preview results")),
    ),
  );

  yield* report(`Preview Metal: ${clean(adapter.vendor)}/${clean(adapter.architecture)}`);
  yield* diagnostics("preview", lines);
  yield* diagnostics(baseline ? "baseline issue" : "preview error", errors);

  const missing = new Set<number>(samples);

  for (const { index, png } of captures) {
    const raw = yield* Schema.decodeEffect(Schema.Uint8ArrayFromBase64)(
      png.slice(prefix.length),
    ).pipe(Effect.mapError(() => failure("Invalid preview image encoding")));

    const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);

    if (
      !missing.delete(index) ||
      bytes.length < 33 ||
      bytes.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452" ||
      bytes.readUInt32BE(16) !== 640 ||
      bytes.readUInt32BE(20) !== 360 ||
      bytes.toString("hex", bytes.length - 12) !== "0000000049454e44ae426082"
    )
      return yield* failure("Unexpected preview sample or invalid 640×360 PNG");

    yield* ws.writeBytes(`.check/preview-${index}.png`, bytes);
  }

  yield* report(`Preview: ${captures.length}/${samples.length} captures, ${errors.length} issues`);

  if (!baseline && (errors.length || missing.size)) return yield* failure("Preview checks failed");
}, Effect.scoped);

const run = Effect.fn("milestone6.run")(function* (url: string) {
  yield* preview(url);
  const restored = yield* live(url, itemId);

  if (restored.published || !sameFilm(film, restored.film))
    return yield* failure("Preview did not restore the original unpublished composition");

  if (baseline || mode === "--preview") return;
  const { revision } = restored;
  const renderer = yield* watchRenderer(url);

  for (const range of [undefined, partial]) {
    const label = range ? "partial" : "full";

    const output = range
      ? `review/ranges/${revision}-${range.from}-${range.until}.mp4`
      : film.output;

    const frames = range ? range.until - range.from : totalFrames(film);
    const before = yield* renderer.snapshot;

    const job = Effect.gen(function* () {
      const start = yield* startExport(url, itemId, revision, range?.from ?? 0, range);
      yield* receipt(label, start, itemId, revision, output);

      return yield* finish(label, start, frames, "8 minutes");
    });

    const result = yield* measure(label, job);
    const after = yield* renderer.snapshot;
    const uploads = after.uploads - before.uploads;

    if (
      !after.loads ||
      uploads < 1 ||
      after.manifests - before.manifests !== uploads + 1 ||
      !result.encoded
    )
      return yield* failure(`${label}: expected a production GPU preflight and segment uploads`);
    yield* report(`${label}: ${uploads} GPU uploads, ${after.loads} cumulative hidden page loads`);
    const current = yield* live(url, itemId);

    if (!current.published || current.revision !== revision || !sameFilm(film, current.film))
      return yield* failure(`${label}: wrong or missing published master`);
  }
});

runDesktop(run);
