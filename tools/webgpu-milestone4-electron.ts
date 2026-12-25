import { Clock, Effect, Option, Schema } from "effect";

import { isGpuWindow } from "../electron/gpuRenderer.ts";
import {
  Composition,
  LiveComposition,
  totalFrames,
  usesGpuFeatures,
  type FrameRange,
} from "../src/core/composition.ts";
import { RenderState, stopPath, waitSaved } from "../src/core/renderState.ts";
import { Workspace } from "../src/core/workspace.ts";
import { GPU_PAGE } from "../src/gpuProtocol.ts";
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
import {
  clearCache,
  corruptNewSegment,
  evictPictures,
  readScenarios,
  segments,
  type Seeded,
} from "./webgpu-milestone4-scenarios.ts";

type Renderer = Effect.Success<ReturnType<typeof watchRenderer>>;

type Result = Effect.Success<ReturnType<typeof finish>>;

const sameFilm = Schema.toEquivalence(Composition);

const checkAdapter = Effect.fn("milestone4.checkAdapter")(function* (renderer: Renderer) {
  const window = yield* renderer.first;

  const adapter = yield* Effect.tryPromise({
    try: () =>
      window.webContents.executeJavaScript(`(async () => {
      if (typeof require !== "undefined" || typeof process !== "undefined") return null;
      const gpu = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      const { vendor, architecture, isFallbackAdapter } = gpu.info;
      return { vendor, architecture, isFallbackAdapter: isFallbackAdapter ?? false };
    })()`),
    catch: () => failure("Cannot inspect the hidden renderer's WebGPU adapter"),
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Adapter)),
    Effect.catchTag("SchemaError", () =>
      Effect.fail(failure("Expected isolated, non-fallback Metal")),
    ),
  );

  yield* report(`Hidden page: no Node globals, WebGPU ${adapter.vendor}/${adapter.architecture}`);
});

const measure = Effect.fn("milestone4.measure")(function* <A, E, R>(
  renderer: Renderer,
  label: string,
  exports: number,
  expectedUploads: number,
  work: Effect.Effect<A, E, R>,
  windows: 1 | 2 = 1,
) {
  const before = yield* renderer.snapshot;
  const start = yield* Clock.currentTimeMillis;
  const value = yield* work;
  const elapsed = (yield* Clock.currentTimeMillis) - start;
  const after = yield* renderer.snapshot;
  const uploads = after.uploads - before.uploads;
  // Only compatibility probes consume a manifest without uploading a segment.
  const probes = after.manifests - before.manifests - uploads;
  yield* report(
    `${label}: ${elapsed} ms wall incl. board requests and status polling, ${probes} preflights, ${uploads} segment uploads, ${after.windows} hidden windows / ${after.loads} loads cumulative`,
  );

  if (after.windows !== windows || after.loads !== windows)
    return yield* failure(`${label}: expected ${windows} hidden windows and page loads`);

  if (probes !== exports || uploads !== expectedUploads)
    return yield* failure(
      `${label}: expected ${exports} preflights and ${expectedUploads} uploads`,
    );

  return value;
});

const edit = Effect.fn("milestone4.edit")(function* (url: string, item: Seeded, film: Composition) {
  const saved = yield* postBoard(
    url,
    item.id,
    "composition",
    { revision: item.revision, film },
    LiveComposition,
  );

  if (saved.published || saved.revision === item.revision || !sameFilm(film, saved.film))
    return yield* failure("Board edit did not create the requested unpublished revision");

  return { ...item, revision: saved.revision };
});

const master = "milestone.mp4";

const begin = Effect.fn("milestone4.begin")(function* (
  url: string,
  label: string,
  item: Seeded,
  range?: FrameRange,
) {
  const output = range ? `review/ranges/${item.revision}-${range.from}-${range.until}.mp4` : master;
  const start = yield* startExport(url, item.id, item.revision, range?.from ?? 450, range);
  yield* receipt(label, start, item.id, item.revision, output);

  return { start, file: `${item.dir}/${output}` };
});

const published = Effect.fn("milestone4.published")(function* (url: string, item: Seeded) {
  const current = yield* live(url, item.id);

  if (!current.published || current.revision !== item.revision || current.film.output !== master)
    return yield* failure("Wrong or missing published master");
});

const render = Effect.fn("milestone4.render")(function* (
  url: string,
  label: string,
  item: Seeded,
  frames: number,
  range?: FrameRange,
) {
  const ws = yield* Workspace;
  const job = yield* begin(url, label, item, range);
  const result = yield* finish(label, job.start, frames, "4 minutes");
  yield* published(url, item);
  yield* ws.regularFile(job.file);

  if ((yield* ws.stat(job.file)).size === 0) return yield* failure(`${label}: empty MP4`);

  return { ...result, file: job.file };
});

const overlap = (jobs: readonly Result[]) =>
  Math.max(...jobs.map((job) => job.startedAt)) < Math.min(...jobs.map((job) => job.endedAt));

const cancelShared = Effect.fn("milestone4.cancelShared")(function* (
  url: string,
  renderer: Renderer,
  cancel: Seeded,
  survivor: Seeded,
) {
  const ws = yield* Workspace;
  const media = yield* renderer.nextMedia(3);

  const [abandoned, retained] = yield* Effect.all(
    [begin(url, "cancel", cancel), begin(url, "survivor", survivor)],
    { concurrency: 2 },
  );

  yield* media.wait;
  const stop = yield* postBoard(url, cancel.id, "render/stop", null, RenderState);

  if (stop.startedAt !== abandoned.start.startedAt || stop.item !== cancel.id)
    return yield* failure("Stop request targeted the wrong render");

  const [stopped, kept] = yield* Effect.all(
    [waitSaved(cancel.id, "30 seconds"), finish("survivor", retained.start, 900, "4 minutes")],
    { concurrency: 2 },
  );

  if (
    Option.isNone(stopped) ||
    stopped.value.status !== "stopped" ||
    stopped.value.startedAt !== abandoned.start.startedAt ||
    stopped.value.revision !== cancel.revision ||
    stopped.value.endedAt === undefined ||
    stopped.value.endedAt <= kept.startedAt ||
    kept.endedAt <= abandoned.start.startedAt ||
    kept.encoded % 90 !== 0
  )
    return yield* failure("Expected two overlapping exports and one confirmed cancellation");

  yield* published(url, survivor);
  const abandonedDoc = yield* live(url, cancel.id);

  if (
    abandonedDoc.published ||
    abandonedDoc.revision !== cancel.revision ||
    (yield* ws.exists(abandoned.file)) ||
    (yield* ws.exists(`${cancel.dir}/history/compositions/latest.json`)) ||
    (yield* ws.exists(stopPath(cancel.id)))
  )
    return yield* failure("Canceled export left a publication or a pending stop");
  yield* report(
    "Concurrent cancellation: survivor published; canceled item has no master or snapshot",
  );
}, Effect.scoped);

const recover = Effect.fn("milestone4.recover")(function* (
  url: string,
  renderer: Renderer,
  item: Seeded,
) {
  const ws = yield* Workspace;
  const range = { from: 0, until: 900 };
  const latest = `${item.dir}/history/compositions/latest.json`;
  const snapshot = yield* ws.readText(latest);
  const before = yield* renderer.snapshot;
  const first = yield* renderer.first;
  yield* evictPictures;

  const media = yield* renderer.nextMedia(2);

  const close = Effect.gen(function* () {
    const window = yield* media.wait;

    if (
      window !== first ||
      window.isDestroyed() ||
      window.webContents.isDestroyed() ||
      !isGpuWindow(window) ||
      window.webContents.getURL() !== new URL(GPU_PAGE, url).href ||
      window.isVisible()
    )
      return yield* failure("Refusing to close anything but the original hidden GPU renderer");

    window.destroy();
  });

  const [lost] = yield* Effect.all([begin(url, "renderer loss", item, range), close], {
    concurrency: 2,
  });

  const failed = yield* waitSaved(item.id, "30 seconds");
  const after = yield* renderer.snapshot;

  if (
    !first.isDestroyed() ||
    after.windows !== 1 ||
    after.loads !== 1 ||
    after.manifests - before.manifests !== 2 ||
    after.uploads !== before.uploads ||
    Option.isNone(failed) ||
    failed.value.item !== item.id ||
    failed.value.owner !== lost.start.owner ||
    failed.value.startedAt !== lost.start.startedAt ||
    failed.value.output !== lost.start.output ||
    failed.value.revision !== item.revision ||
    failed.value.status !== "failed" ||
    failed.value.endedAt === undefined ||
    !failed.value.log.some((line) => line.includes("desktop GPU renderer closed unexpectedly"))
  )
    return yield* failure("Expected the active export to fail specifically on renderer loss");

  yield* published(url, item);

  if (
    (yield* ws.exists(lost.file)) ||
    (yield* segments).size !== 0 ||
    (yield* ws.readText(latest)) !== snapshot
  )
    return yield* failure(
      "Renderer loss published a range, cached a picture or changed the master",
    );
  yield* report("Renderer closed during media fetch: failed receipt, no range, master intact");

  const retry = yield* measure(
    renderer,
    "renderer recovery",
    1,
    10,
    render(url, "renderer recovery", item, 900, range),
    2,
  );

  yield* expectWork("renderer recovery", retry, 900, 0, false);
}, Effect.scoped);

const run = Effect.fn("milestone4.run")(function* (url: string) {
  const ws = yield* Workspace;
  const scenarios = yield* readScenarios;
  const { primary } = scenarios;
  const renderer = yield* watchRenderer(url);
  const initial = yield* live(url, primary.id);

  if (
    (scenarios.kind === "large") !== (mode === "--large") ||
    initial.revision !== primary.revision ||
    initial.published ||
    !usesGpuFeatures(initial.film) ||
    Object.values(initial.assets).includes("missing") ||
    (yield* segments).size !== 0
  )
    return yield* failure("Expected a cold, unpublished GPU composition and complete media");

  if (scenarios.kind === "large") {
    const frames = totalFrames(initial.film);
    const first = initial.film.scenes[0];

    if (!first) return yield* failure("Missing repeated large fixture scene");

    const [result] = yield* Effect.all(
      [
        measure(renderer, "large", 1, 1, render(url, "large", primary, frames)),
        checkAdapter(renderer),
      ],
      { concurrency: 2 },
    );

    yield* expectWork("large", result, first.frames, frames - first.frames, true);

    const cached = yield* segments;
    const [file] = cached;

    if (cached.size !== 1 || !file) return yield* failure("Expected one bounded cached segment");
    const segment = yield* ws.stat(file);
    const final = yield* ws.stat(result.file);
    yield* report(
      `Large export: 1 unique cached video segment ${segment.size} bytes, final ${final.size} bytes; hidden renderer ${yield* renderer.memory}`,
    );

    return;
  }

  const single = Effect.fnUntraced(function* (
    label: string,
    item: Seeded,
    encoded: number,
    reused: number,
    mixed: boolean,
    uploads: number,
    range?: FrameRange,
  ) {
    const result = yield* measure(
      renderer,
      label,
      1,
      uploads,
      render(url, label, item, encoded + reused, range),
    );

    yield* expectWork(label, result, encoded, reused, mixed);

    return result;
  });

  const [cold] = yield* Effect.all(
    [single("cold", primary, 900, 0, true, 10), checkAdapter(renderer)],
    { concurrency: 2 },
  );

  if ((yield* segments).size !== 10) return yield* failure("Expected ten distinct cold segments");
  yield* ws.copy(cold.file, ".check/cold.mp4");

  const warm = yield* single("warm", primary, 0, 900, false, 0);
  yield* ws.copy(warm.file, ".check/warm.mp4");
  const partial = yield* single("partial", primary, 40, 90, true, 2, scenarios.partial);
  yield* ws.copy(partial.file, ".check/partial.mp4");

  const frame = { from: 465, until: 466 };
  const still = yield* single("GLB frame 465", primary, 1, 0, true, 1, frame);
  yield* ws.copy(still.file, ".check/still.mp4");
  const repeated = yield* single("warm GLB frame 465", primary, 0, 1, false, 0, frame);
  yield* ws.copy(repeated.file, ".check/still-warm.mp4");

  const edited = yield* edit(url, primary, scenarios.edited);
  const changed = yield* single("edited", edited, 90, 810, false, 1);
  yield* ws.copy(changed.file, ".check/edited.mp4");

  const audio = yield* edit(url, edited, scenarios.audioOnly);
  const remixed = yield* single("audio", audio, 0, 900, true, 0);
  yield* ws.copy(remixed.file, ".check/audio.mp4");

  const variants = yield* measure(
    renderer,
    "variants",
    3,
    3,
    Effect.forEach(scenarios.variants, (item) => render(url, item.id, item, 900), {
      concurrency: 3,
    }),
  );

  if (!overlap(variants)) return yield* failure("The three variant exports did not overlap");

  for (const result of variants) yield* expectWork("variant", result, 90, 810, false);

  // Same uncached cut on two distinct items. Either subscriber may earn each fresh receipt.
  const [a, b] = scenarios.variants;
  const cut = { from: 425, until: 552 };

  const pair = yield* measure(
    renderer,
    "shared cut",
    2,
    2,
    Effect.all([render(url, "shared A", a, 127, cut), render(url, "shared B", b, 127, cut)], {
      concurrency: 2,
    }),
  );

  if (
    !overlap(pair) ||
    pair[0].encoded + pair[1].encoded !== 37 ||
    pair[0].reused + pair[1].reused !== 217 ||
    pair[0].mixed === pair[1].mixed
  )
    return yield* failure("Shared cut should encode the two edges and mix the AAC track only once");

  const before = yield* segments;
  yield* ws.importFile(yield* ws.regularFile(".check/spin.glb"), `${primary.dir}/spin.glb`);
  const refreshed = yield* live(url, primary.id);

  if (
    refreshed.revision === audio.revision ||
    refreshed.published ||
    !sameFilm(refreshed.film, scenarios.audioOnly)
  )
    return yield* failure("Replacing only GLB bytes did not invalidate the published revision");
  const model = { ...primary, revision: refreshed.revision };
  const updated = yield* single("model", model, 90, 810, false, 1);
  yield* ws.copy(updated.file, ".check/model.mp4");

  yield* corruptNewSegment(before);
  yield* single("corruption repair", model, 90, 810, false, 1);
  yield* single("repaired cache", model, 0, 900, false, 0);

  yield* clearCache;
  const clean = yield* single("clean", scenarios.clean, 900, 0, true, 10);
  yield* ws.copy(clean.file, ".check/clean.mp4");

  if (Math.max(warm.elapsed, changed.elapsed, remixed.elapsed) >= cold.elapsed)
    return yield* failure(
      "Expected warm, one-scene edit and audio-only renders to beat the cold render",
    );

  yield* clearCache;
  yield* measure(
    renderer,
    "cancel + survivor",
    2,
    10,
    cancelShared(url, renderer, scenarios.cancel, scenarios.survivor),
  );
  yield* single("retry canceled item", scenarios.cancel, 0, 900, false, 0);
  yield* recover(url, renderer, scenarios.cancel);
});

runDesktop(run);
