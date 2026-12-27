import { Option } from "effect";

import { fadeAt, sceneUsesGpuFeatures } from "../../../src/core/composition.ts";
import type { PaintSlot } from "./composite-strip.ts";
import type { LiveFilm } from "./composition-clip.ts";
import { BitmapCache, loadBitmap, type PaintRequest } from "./composition-images.ts";
import { cover, drawLayer, plan, type PreparedShot } from "./composition-paint.ts";
import { PreviewPressure } from "./gpu/gpu-preview-resources.ts";

const PLAN_BYTES = 8 * 1024 * 1024;

const BITMAP_BYTES = 16 * 1024 * 1024;

const JPEG_QUALITY = 0.7;

const HAVE_METADATA = 1;

const HAVE_CURRENT_DATA = 2;

const RELEASE_IDLE_MS = 100;

const RENDER_TIMEOUT_MS = 4000;

const SEEK_TOLERANCE = 1e-3;

const LANES = 4;

interface Lane {
  element: HTMLVideoElement;
  readonly src: string;
  busy: boolean;
}

function once(target: HTMLVideoElement, event: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("Aborted"));

      return;
    }

    const cleanup = () => {
      target.removeEventListener(event, done);
      target.removeEventListener("error", failed);
      target.removeEventListener("emptied", failed);
      signal.removeEventListener("abort", aborted);
    };

    const done = () => {
      cleanup();
      resolve();
    };

    const failed = () => {
      cleanup();
      reject(new Error(`Cannot read ${target.currentSrc}`));
    };

    const aborted = () => {
      cleanup();
      reject(new Error("Aborted"));
    };

    target.addEventListener(event, done);
    target.addEventListener("error", failed);
    target.addEventListener("emptied", failed);
    signal.addEventListener("abort", aborted, { once: true });
  });
}

function release(element: HTMLVideoElement) {
  element.pause();
  element.removeAttribute("src");
  element.load();
}

/** Draws one timeline slot from a composition, keeping the planned scenes and layer bitmaps. */
export function createStripPainter() {
  let previous: { doc: LiveFilm; width: number; shots: PreparedShot[] } | undefined;
  const cache = new BitmapCache<ImageBitmap>(BITMAP_BYTES);
  const lanes = new Set<Lane>();
  const renders = new Set<AbortController>();
  const inFlightBitmaps = new Map<string, Promise<ImageBitmap | undefined>>();
  const borrowed = new Map<AbortSignal, Map<string, PaintRequest>>();
  let decoding = new AbortController();
  let canvas: HTMLCanvasElement | undefined;
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  let releaseGpu: (() => Promise<void>) | undefined;

  function detach(lane: Lane) {
    if (lanes.delete(lane)) release(lane.element);
  }

  function borrow(src: string) {
    clearTimeout(releaseTimer);
    const idle = [...lanes].filter((lane) => !lane.busy);
    let lane = idle.find((candidate) => candidate.src === src);

    if (!lane) {
      if (lanes.size >= LANES) {
        if (!idle[0]) throw new Error("No free strip decoder");
        detach(idle[0]);
      }

      const element = document.createElement("video");
      element.muted = true;
      element.preload = "metadata";
      element.playsInline = true;
      element.crossOrigin = src.startsWith("/") ? null : "anonymous";
      lane = { element, src, busy: false };
      lanes.add(lane);
    }

    lane.busy = true;

    return lane;
  }

  function releaseWhenIdle() {
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => {
      releaseTimer = undefined;

      for (const lane of lanes) if (!lane.busy) detach(lane);
    }, RELEASE_IDLE_MS);
  }

  function bitmap(asset: PaintRequest) {
    const cached = cache.get(asset.key);

    if (cached) return cached;
    const loading = inFlightBitmaps.get(asset.key);

    if (loading) return loading;

    const pending = decode(asset, decoding.signal).finally(() => {
      if (inFlightBitmaps.get(asset.key) === pending) inFlightBitmaps.delete(asset.key);
    });

    inFlightBitmaps.set(asset.key, pending);

    return pending;
  }

  async function decode(
    asset: PaintRequest,
    signal: AbortSignal,
  ): Promise<ImageBitmap | undefined> {
    signal.throwIfAborted();

    try {
      const image = await loadBitmap(asset.url, signal, asset);

      if (signal.aborted) {
        image.close();
        signal.throwIfAborted();
      }

      cache.remember(asset.key, image);

      return image;
    } catch (error) {
      if (signal.aborted) throw error;

      return undefined;
    }
  }

  async function videoAt(
    lane: Lane,
    time: number,
    signal: AbortSignal,
  ): Promise<HTMLVideoElement | undefined> {
    signal.throwIfAborted();

    try {
      const { element, src } = lane;

      if (!element.src) {
        element.src = src;
        await once(element, "loadedmetadata", signal);
      } else if (element.readyState < HAVE_METADATA) {
        if (element.error) throw new Error(`Cannot read ${src}`);
        await once(element, "loadedmetadata", signal);
      }

      if (element.error) throw new Error(`Cannot read ${src}`);

      signal.throwIfAborted();
      const duration = Number.isFinite(element.duration) ? element.duration : 0;

      if (duration <= 0 || element.videoHeight === 0) throw new Error(`No frames in ${src}`);

      if (
        !(
          Math.abs(element.currentTime - time) < SEEK_TOLERANCE &&
          element.readyState >= HAVE_CURRENT_DATA
        )
      ) {
        const at = Math.min(Math.max(0, time) + 0.00001, Math.max(0, duration - 0.0001));

        element.currentTime = at;
        await once(element, "seeked", signal);
      }

      signal.throwIfAborted();

      return element;
    } catch (error) {
      detach(lane);

      if (signal.aborted) throw error;

      return undefined;
    }
  }

  async function layerBitmaps(shot: PreparedShot, frame: number, signal: AbortSignal) {
    const active = shot.layers.filter(({ span }) => span.from <= frame && frame < span.until);
    const wanted = new Map<string, PaintRequest>();

    for (const { asset } of active) {
      if (!asset || wanted.has(asset.key)) continue;

      wanted.set(asset.key, asset);
    }

    borrowed.set(signal, wanted);
    const protectedAssets = new Map<string, PaintRequest>();
    let total = 0;

    for (const group of borrowed.values()) {
      for (const [key, asset] of group) {
        if (protectedAssets.has(key)) continue;
        protectedAssets.set(key, asset);
        total += asset.width * asset.height * 4;
      }
    }

    cache.reserve(protectedAssets, new Set(wanted.keys()), total);
    const assets = [...wanted.values()];
    const images = await Promise.all(assets.map(bitmap));

    signal.throwIfAborted();
    const bitmaps = new Map<string, ImageBitmap>();

    assets.forEach((asset, index) => {
      const image = images[index];

      if (image) bitmaps.set(asset.key, image);
    });

    return { active, bitmaps, complete: images.every((image) => image !== undefined) };
  }

  const paint: PaintSlot = async (doc, slot, size, signal) => {
    const render = new AbortController();

    renders.add(render);
    let lane: Lane | undefined;
    const stopped = Promise.withResolvers<never>();

    const cancel = () => {
      if (lane) detach(lane);
      stopped.reject(render.signal.reason);
    };

    const abort = () => render.abort(new Error("Aborted"));

    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });

    const timer = setTimeout(() => render.abort(new Error("Timed out")), RENDER_TIMEOUT_MS);
    let finished = false;

    try {
      const active = render.signal;

      active.throwIfAborted();
      const width = Math.max(1, Math.round(size.width));
      const height = Math.max(1, Math.round(size.height));

      if (previous?.doc !== doc || previous.width !== width)
        previous = {
          doc,
          width,
          shots: plan(doc, width / doc.film.width, PLAN_BYTES, previous?.shots),
        };
      const shot = previous.shots[slot.shot];

      if (!shot) throw new Error(`No shot at ${slot.shot}`);

      const video = Option.getOrUndefined(slot.video);

      if (video) lane = borrow(video.src);
      active.addEventListener("abort", cancel, { once: true });

      const prepared = Promise.all([
        video && lane ? videoAt(lane, video.time, active) : undefined,
        layerBitmaps(shot, slot.frame, active),
      ]);

      const [frame, layers] = await Promise.race([prepared, stopped.promise]);

      active.throwIfAborted();

      const complete = layers.complete && (!Option.isSome(slot.video) || frame !== undefined);

      const { width: filmWidth, height: filmHeight } = doc.film;
      const fade = fadeAt(shot.scene, slot.frame);
      const gpu = sceneUsesGpuFeatures(shot.scene);

      if (gpu && globalThis.navigator?.gpu) {
        try {
          const { paintGpuSlot, releaseStripGpu } = await import("./strip-gpu.ts");
          active.throwIfAborted();
          releaseGpu = releaseStripGpu;

          const job = paintGpuSlot(
            doc,
            {
              width: filmWidth,
              height: filmHeight,
              pixelWidth: width,
              pixelHeight: height,
              scene: shot.scene,
              frame: slot.frame,
              layers: layers.active,
              getBitmap: (key) => layers.bitmaps.get(key),
              ...(frame && { video: frame }),
              fade,
            },
            JPEG_QUALITY,
            active,
          );

          const picture = await Promise.race([job, stopped.promise]);

          active.throwIfAborted();

          if (picture) {
            finished = true;

            return { picture, complete };
          }
        } catch (error) {
          active.throwIfAborted();

          if (error instanceof PreviewPressure) throw error;
        }
      }

      canvas ??= document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d", { alpha: false });

      if (!ctx) throw new Error("Canvas unavailable");

      const scale = Math.min(width / filmWidth, height / filmHeight);
      const dx = (width - filmWidth * scale) / 2;
      const dy = (height - filmHeight * scale) / 2;

      ctx.setTransform(scale, 0, 0, scale, dx, dy);
      ctx.fillStyle = shot.scene.background;
      ctx.fillRect(0, 0, filmWidth, filmHeight);

      if (frame) cover(ctx, frame, filmWidth, filmHeight);

      for (const entry of layers.active) {
        drawLayer(
          ctx,
          entry,
          slot.frame,
          filmWidth,
          entry.asset ? layers.bitmaps.get(entry.asset.key) : undefined,
        );
      }

      if (fade < 1) {
        ctx.fillStyle = "#000";
        ctx.globalAlpha = 1 - fade;
        ctx.fillRect(0, 0, filmWidth, filmHeight);
        ctx.globalAlpha = 1;
      }

      const picture = canvas.toDataURL("image/jpeg", JPEG_QUALITY);

      finished = true;

      return { picture, complete: complete && !gpu };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);

      render.signal.removeEventListener("abort", cancel);

      renders.delete(render);
      borrowed.delete(render.signal);

      if (lane && lanes.has(lane)) {
        if (!finished) detach(lane);
        else {
          lane.busy = false;
          releaseWhenIdle();
        }
      }

      if (!renders.size && inFlightBitmaps.size) {
        decoding.abort();
        decoding = new AbortController();
        inFlightBitmaps.clear();
      }
    }
  };

  return Object.assign(paint, {
    concurrency: LANES,
    release() {
      for (const render of renders) render.abort(new Error("Aborted"));
      renders.clear();
      borrowed.clear();
      clearTimeout(releaseTimer);

      for (const lane of lanes) detach(lane);
      decoding.abort();
      decoding = new AbortController();
      inFlightBitmaps.clear();
      canvas = undefined;
      previous = undefined;
      cache.dispose();
      const pending = releaseGpu?.();
      releaseGpu = undefined;

      return pending;
    },
  });
}
