import { Input, MP4, QTFF, UrlSource, VideoSampleSink, WEBM, type VideoSample } from "mediabunny";

import {
  activeLayers,
  fadeAt,
  pictureAt,
  placement,
  secondsAt,
  textHeight,
  timeline,
  totalFrames,
  type Caption,
  type Composition,
  type FrameRange,
  type Scene,
} from "../../../src/core/composition.ts";
import { buildCompositionGpuFrame } from "./composition-gpu.ts";
import { loadBitmap } from "./composition-images.ts";
import type { PaintLayer } from "./composition-paint.ts";
import { CompositionScenes } from "./composition-scene3d.ts";
import { GpuVideoExporter, type GpuExportResult } from "./gpu/gpu-export.ts";

interface ExportOptions {
  readonly film: Composition;
  readonly range: FrameRange;
  readonly sourceUrl: (src: string) => string;
  readonly captionUrl: (caption: Caption, width: number) => string;
  readonly signal?: AbortSignal;
}

function paintLayers(scene: Scene, from: number, until: number, options: ExportOptions) {
  return activeLayers(scene, from, until).map((layer): PaintLayer => {
    const span = placement(layer, scene.frames);

    if (layer.kind === "text") {
      const { width } = options.film;
      const url = options.captionUrl(layer, width);

      return { layer, span, asset: { url, key: url, width, height: textHeight(layer) } };
    }

    if (layer.kind === "image") {
      const url = options.sourceUrl(layer.src);

      const peak = (start = 1, end = start) =>
        Math.max(start, end) + (layer.easing === "spring" ? Math.abs(end - start) * 0.1 : 0);

      const x = peak(layer.scaleX, layer.toScaleX);
      const y = peak(layer.scaleY, layer.toScaleY);
      const fit = layer.fit ?? "stretch";
      const width = Math.ceil(layer.width * (fit === "stretch" ? x : Math.max(x, y)));
      const height = Math.ceil(layer.height * (fit === "stretch" ? y : Math.max(x, y)));
      const key = `${url}:${fit}:${width}x${height}`;

      return { layer, span, asset: { url, key, width, height, preserveAspect: fit !== "stretch" } };
    }

    return { layer, span, asset: undefined };
  });
}

class ExportBitmaps {
  private readonly images = new Map<string, ImageBitmap>();
  readonly get = (key: string) => this.images.get(key);

  async prepare(layers: readonly PaintLayer[], maxDimension: number, signal: AbortSignal) {
    const visible = new Set<string>();
    let weight = 0;

    for (const { asset } of layers) {
      if (!asset || visible.has(asset.key)) continue;
      visible.add(asset.key);
      weight += asset.width * asset.height;
    }

    // Divide 256 MiB across visible requests; allow cover crops extra source pixels.
    const share = Math.sqrt((64 * 1024 * 1024) / Math.max(1, weight));

    const requests = layers.map(({ layer, span, asset }) => {
      if (!asset) return { layer, span, asset };
      const cover = layer.kind === "image" && layer.fit === "cover";

      const scale = Math.min(
        cover ? 3 : 1,
        share,
        maxDimension / Math.max(asset.width, asset.height),
      );

      const width = Math.max(1, Math.floor(asset.width * scale));
      const height = Math.max(1, Math.floor(asset.height * scale));
      const key = `${asset.key}:${width}x${height}`;

      return { layer, span, asset: { ...asset, key, width, height } };
    });

    const keys = new Set(requests.map(({ asset }) => asset?.key));

    for (const [key, bitmap] of this.images) {
      if (!keys.has(key)) {
        bitmap.close();
        this.images.delete(key);
      }
    }

    for (const { asset } of requests) {
      if (!asset || this.images.has(asset.key)) continue;
      const bitmap = await loadBitmap(asset.url, signal, asset);
      this.images.set(asset.key, bitmap);
      signal.throwIfAborted();
    }

    return requests;
  }

  dispose() {
    for (const bitmap of this.images.values()) bitmap.close();
    this.images.clear();
  }
}

async function* shotFrames(
  scene: Scene,
  from: number,
  until: number,
  { film, sourceUrl, signal }: ExportOptions,
): AsyncGenerator<{ frame: number; video?: VideoFrame }> {
  const video = scene.video;

  if (!video) {
    for (let frame = from; frame < until; frame++) yield { frame };

    return;
  }

  const time = (frame: number) => secondsAt(film.fps, pictureAt(video, frame)) + 0.000001;
  let sourceFailure: { error: unknown } | undefined;

  const input: Input = new Input({
    formats: [MP4, QTFF, WEBM],
    source: new UrlSource(new URL(sourceUrl(video.src), location.href), {
      requestInit: { cache: "no-store" },
      maxCacheSize: 32 * 1024 * 1024,
      getRetryDelay: () => null,
      handleUnhandledError: (error) => {
        sourceFailure ??= { error };
        input.dispose();
      },
    }),
  });

  const dispose = () => input.dispose();
  signal?.addEventListener("abort", dispose, { once: true });

  try {
    signal?.throwIfAborted();
    const track = await input.getPrimaryVideoTrack();

    if (!track) throw new Error("Source has no video track");
    const hdr = await track.hasHighDynamicRange();
    let surface: OffscreenCanvas | undefined;

    function asFrame(sample: VideoSample) {
      if (!sample.rotation && !sample.flip && !hdr) return sample.toVideoFrame();
      // toVideoFrame omits container rotation. Draw oriented pixels into an SDR surface.
      const { displayWidth: width, displayHeight: height } = sample;

      if (!surface || surface.width !== width || surface.height !== height)
        surface = new OffscreenCanvas(width, height);
      const ctx = surface.getContext("2d", { colorSpace: "srgb" });

      if (!ctx) throw new Error("Could not convert video sample");
      ctx.clearRect(0, 0, width, height);
      sample.draw(ctx, 0, 0, width, height);

      return new VideoFrame(surface, { timestamp: sample.microsecondTimestamp });
    }

    const samples = new VideoSampleSink(track).samples(time(from));
    let current: VideoFrame | undefined;
    let next: VideoSample | void = undefined;

    try {
      next = (await samples.next()).value;

      if (!next) throw new Error("Source has no video frames");

      for (let frame = from; frame < until; frame++) {
        signal?.throwIfAborted();
        const timestamp = time(frame);

        // Hold the last picture through gaps and beyond EOF, including a seek past the tail.
        while (next && (!current || next.timestamp <= timestamp)) {
          current?.close();
          current = asFrame(next);
          next.close();
          next = undefined;
          next = (await samples.next()).value;
        }

        if (!current) throw new Error("Missing source video frame");
        yield { frame, video: current };

        if (sourceFailure) throw sourceFailure.error;
      }
    } finally {
      current?.close();
      next?.close();
      await samples.return();
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw sourceFailure ? sourceFailure.error : error;
  } finally {
    signal?.removeEventListener("abort", dispose);
    dispose();
  }
}

function startExporter(film: Composition, signal: AbortSignal) {
  const { width, height, fps } = film;
  const startup = Promise.withResolvers<GpuVideoExporter>();
  const abort = () => startup.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  void GpuVideoExporter.create({ width, height, fps: fps.num / fps.den })
    .then((exporter) => {
      if (signal.aborted) exporter.dispose();
      else startup.resolve(exporter);
    })
    .catch(startup.reject);

  return startup.promise.finally(() => signal.removeEventListener("abort", abort));
}

export async function exportCompositionGpu(options: ExportOptions): Promise<GpuExportResult> {
  const { film, range, sourceUrl, signal = new AbortController().signal } = options;
  signal.throwIfAborted();

  if (
    !Number.isSafeInteger(range.from) ||
    !Number.isSafeInteger(range.until) ||
    range.from < 0 ||
    range.from >= range.until ||
    range.until > totalFrames(film)
  )
    throw new RangeError("Expected a nonempty range within the composition");

  const { width, height, fps } = film;

  if (range.until - range.from > Math.max(1, Math.round((3 * fps.num) / fps.den)))
    throw new RangeError("GPU segment exceeds three seconds.");

  const bitmaps = new ExportBitmaps();
  let scenes: CompositionScenes | undefined;
  const exporter = await startExporter(film, signal);
  const abort = () => exporter.dispose();
  signal.addEventListener("abort", abort, { once: true });

  try {
    signal.throwIfAborted();

    for (const shot of timeline(film)) {
      const { scene } = shot;
      const from = Math.max(0, range.from - shot.from);
      const until = Math.min(scene.frames, range.until - shot.from);

      if (from >= until) continue;
      const planned = paintLayers(scene, from, until, options);

      for await (const picture of shotFrames(scene, from, until, options)) {
        signal.throwIfAborted();
        const { frame } = picture;
        const visible = planned.filter(({ span }) => span.from <= frame && frame < span.until);

        const layers = await bitmaps.prepare(
          visible,
          exporter.device.limits.maxTextureDimension2D,
          signal,
        );

        let textures: ReadonlyMap<string, GPUTexture> | undefined;

        if (layers.some(({ layer }) => layer.kind === "scene3d")) {
          scenes ??= new CompositionScenes();
          textures = await scenes.render(exporter.device, scene, frame, fps, sourceUrl, signal);
        } else if (scenes) {
          await scenes.dispose();
          scenes = undefined;
        }

        signal.throwIfAborted();
        await exporter.encodeFrame(
          buildCompositionGpuFrame({
            ...picture,
            width,
            height,
            pixelWidth: width,
            pixelHeight: height,
            scene,
            layers,
            getBitmap: bitmaps.get,
            ...(textures && { textures }),
            fade: fadeAt(scene, frame),
          }),
        );
      }
    }

    return await exporter.finish();
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
    bitmaps.dispose();

    try {
      await scenes?.dispose();
    } finally {
      exporter.dispose();
    }
  }
}
