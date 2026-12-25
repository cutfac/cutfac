import { Schema } from "effect";

import { timeline, type Scene } from "../../../src/core/composition.ts";
import { CompositionGpuSurface, type CompositionPaintInput } from "../lib/composition-gpu.ts";
import type { LiveFilm } from "../lib/composition-preview.ts";
import type { SeekRequest, SeekResult } from "../lib/frame-seeker.ts";
import type { PlaybackReply, PlaybackRequest } from "../lib/playback-protocol.ts";
import type { Report } from "./metrics.ts";

export type Path = "native" | "WebCodecs" | "unknown" | "proxy";

type Observe = (index: number, path: Path, input: CompositionPaintInput) => void;

class Handles<T extends object> {
  readonly #sizes = new WeakMap<T, number>();
  count = 0;
  peak = 0;
  bytes = 0;
  peakBytes = 0;
  created = 0;

  add(handle: T, size = 0) {
    this.#sizes.set(handle, size);
    this.created++;
    this.peak = Math.max(this.peak, ++this.count);
    this.bytes += size;
    this.peakBytes = Math.max(this.peakBytes, this.bytes);
  }

  release(handle: T) {
    const size = this.#sizes.get(handle);

    if (size === undefined) return;
    this.#sizes.delete(handle);
    this.count--;
    this.bytes -= size;
  }

  summary() {
    const counts = `${this.created}/${this.peak}/${this.count}`;
    this.created = 0;
    this.peak = this.count;
    this.peakBytes = this.bytes;

    return counts;
  }
}

const mib = 1024 * 1024;

// Across the renderer: up to three 12-frame/96 MiB rings, three 3D snapshots
// and one incoming frame before ring eviction, each snapshot/inbound at most UHD.
const frameLimit = 40;

const frameBytes = (3 * 96 + 4 * 32) * mib;

// A playback worker holds at most 12 uncredited tickets. Delivered frames are a subset of them.
const ticketLimit = 12;

const Credit = Schema.Struct({ type: Schema.Literal("credit"), ticket: Schema.Finite });

const texelBytes: Partial<Record<GPUTextureFormat, number>> = {
  r8unorm: 1,
  r16float: 2,
  rg8unorm: 2,
  depth16unorm: 2,
  rgba8unorm: 4,
  "rgba8unorm-srgb": 4,
  bgra8unorm: 4,
  "bgra8unorm-srgb": 4,
  r32float: 4,
  rg16float: 4,
  depth32float: 4,
  rgba16float: 8,
  rg32float: 8,
  "depth24plus-stencil8": 8,
  "depth32float-stencil8": 8,
  rgba32float: 16,
};

// Unlisted formats (depth24plus, compressed, packed) are assumed 4 B/texel and named in the report.
const formatBytes = (texture: GPUTexture, texel: number) => {
  let pixels = 0;

  for (let level = 0; level < texture.mipLevelCount; level++)
    pixels += Math.max(1, texture.width >> level) * Math.max(1, texture.height >> level);

  return pixels * texture.depthOrArrayLayers * texture.sampleCount * texel;
};

interface LanePeaks {
  tickets: number;
  ticketBytes: number;
  frames: number;
  frameBytes: number;
}

class Lane {
  readonly #tickets = new Map<number, number>();
  readonly frames = new Handles<VideoFrame>();
  ticketBytes = 0;
  terminated = false;

  constructor(private readonly peaks: LanePeaks) {}

  get tickets() {
    return this.#tickets.size;
  }

  hold(ticket: number, bytes: number) {
    this.#tickets.set(ticket, bytes);
    this.ticketBytes += bytes;
    this.peaks.tickets = Math.max(this.peaks.tickets, this.#tickets.size);
    this.peaks.ticketBytes = Math.max(this.peaks.ticketBytes, this.ticketBytes);
  }

  credit(ticket: number) {
    const bytes = this.#tickets.get(ticket);

    if (bytes === undefined) return;
    this.#tickets.delete(ticket);
    this.ticketBytes -= bytes;
  }

  adopt(frame: VideoFrame) {
    this.frames.add(frame, frame.codedWidth * frame.codedHeight * 4);
    this.peaks.frames = Math.max(this.peaks.frames, this.frames.count);
    this.peaks.frameBytes = Math.max(this.peaks.frameBytes, this.frames.bytes);
  }

  terminate() {
    this.terminated = true;
    this.#tickets.clear();
    this.ticketBytes = 0;
  }
}

export function instrument(device: GPUDevice, report: Report) {
  const workers = new Handles<Worker>();
  const textures = new Handles<GPUTexture>();
  const formatted = new Handles<GPUTexture>();
  const unknownFormats = new Set<GPUTextureFormat>();
  let unknownTextures = 0;
  const frames = new Handles<VideoFrame>();
  const peaks: LanePeaks = { tickets: 0, ticketBytes: 0, frames: 0, frameBytes: 0 };
  const lanes = new Map<Worker, Lane>();
  const sources = new WeakMap<VideoFrame, Lane>();
  let scoped = false;
  const paths = new WeakMap<VideoFrame, Path>();
  const observers = new WeakMap<Scene, Observe>();
  const stop = new AbortController();
  const restore: (() => void)[] = [];

  function replace<T, K extends keyof T>(object: T, key: K, value: T[K]) {
    const before = object[key];
    object[key] = value;
    restore.unshift(() => {
      object[key] = before;
    });
  }

  const remember = (frame: VideoFrame, path: Path) => {
    frames.add(frame, frame.codedWidth * frame.codedHeight * 4);
    paths.set(frame, path);

    return frame;
  };

  const attribute = (frame: VideoFrame, lane: Lane | undefined) => {
    if (!lane) return frame;
    sources.set(frame, lane);
    lane.adopt(frame);

    return frame;
  };

  const pathOf = (source: CompositionPaintInput["video"]): Path => {
    if (!source) return "proxy";

    return source instanceof HTMLVideoElement ? "native" : (paths.get(source) ?? "unknown");
  };

  const dispose = () => {
    stop.abort();

    for (const reset of restore) reset();
  };

  const checkReleased = (label: string) => {
    if (workers.count || frames.count || textures.bytes >= mib)
      report.errors.push(`${label}: resources not released`);
  };

  const live = () =>
    `${workers.count}/${frames.count}/${textures.count} (${(textures.bytes / mib).toFixed(2)} MiB)`;

  try {
    const { clone, close } = VideoFrame.prototype;
    const { terminate, postMessage } = Worker.prototype;
    const { createTexture } = GPUDevice.prototype;
    const { destroy } = GPUTexture.prototype;
    const { render } = CompositionGpuSurface.prototype;

    replace(
      window,
      "VideoFrame",
      new Proxy(VideoFrame, {
        construct(target, args, ctor) {
          const frame: VideoFrame = Reflect.construct(target, args, ctor);
          const source: unknown = args[0];
          const lane = source instanceof target ? sources.get(source) : undefined;

          return attribute(remember(frame, pathOf(args[0])), lane);
        },
      }),
    );
    replace(VideoFrame.prototype, "clone", function (this: VideoFrame) {
      return attribute(remember(clone.call(this), pathOf(this)), sources.get(this));
    });
    replace(VideoFrame.prototype, "close", function (this: VideoFrame) {
      close.call(this);
      frames.release(this);
      sources.get(this)?.frames.release(this);
    });
    replace(
      window,
      "Worker",
      new Proxy(Worker, {
        construct(target, args, ctor) {
          const worker: Worker = Reflect.construct(target, args, ctor);
          const lane = new Lane(peaks);
          workers.add(worker);
          lanes.set(worker, lane);
          worker.addEventListener(
            "message",
            ({ data }: MessageEvent<PlaybackReply | SeekResult>) => {
              if (!("frame" in data) || !(data.frame instanceof VideoFrame)) return;
              const { frame } = data;
              attribute(remember(frame, "WebCodecs"), lane);

              if ("ticket" in data && data.ticket !== undefined)
                lane.hold(data.ticket, frame.codedWidth * frame.codedHeight * 4);
            },
            { signal: stop.signal },
          );

          return worker;
        },
      }),
    );
    replace(
      Worker.prototype,
      "postMessage",
      function (
        this: Worker,
        message: PlaybackRequest | SeekRequest,
        options?: Transferable[] | StructuredSerializeOptions,
      ) {
        if (Schema.is(Credit)(message)) lanes.get(this)?.credit(message.ticket);
        postMessage.call(this, message, Array.isArray(options) ? { transfer: options } : options);
      },
    );
    replace(Worker.prototype, "terminate", function (this: Worker) {
      terminate.call(this);
      workers.release(this);
      lanes.get(this)?.terminate();
    });
    replace(GPUDevice.prototype, "createTexture", function (this: GPUDevice, descriptor) {
      const texture = createTexture.call(this, descriptor);

      const pixels =
        texture.width * texture.height * texture.depthOrArrayLayers * texture.sampleCount;

      textures.add(texture, pixels * 4);
      const texel = texelBytes[texture.format];

      if (texel === undefined) {
        unknownFormats.add(texture.format);
        unknownTextures++;
      }

      formatted.add(texture, formatBytes(texture, texel ?? 4));

      return texture;
    });
    replace(GPUTexture.prototype, "destroy", function (this: GPUTexture) {
      destroy.call(this);
      textures.release(this);
      formatted.release(this);
    });
    replace(
      CompositionGpuSurface.prototype,
      "render",
      function (this: CompositionGpuSurface, input) {
        const presented = render.call(this, input);

        if (presented) observers.get(input.scene)?.(input.frame, pathOf(input.video), input);

        return presented;
      },
    );
    device.addEventListener(
      "uncapturederror",
      () => report.errors.push("WebGPU uncaptured error"),
      {
        signal: stop.signal,
      },
    );
  } catch (error) {
    dispose();
    throw error;
  }

  return {
    dispose,
    async idle() {
      const before = live();
      const start = performance.now();
      await new Promise<void>((resolve) => window.setTimeout(resolve, 4200));
      checkReleased("Mounted idle");
      report.lines.push(
        `Mounted idle ${(performance.now() - start).toFixed(0)} ms before disposal: live workers/VideoFrames/textures (RGBA8 equivalent) ${before} -> ${live()}`,
      );
    },
    observe(doc: LiveFilm, seen: Observe) {
      for (const { scene, from } of timeline(doc.film))
        observers.set(scene, (local, path, input) => seen(from + local, path, input));

      return () => {
        for (const scene of doc.film.scenes) observers.delete(scene);
      };
    },
    async released(label: string, lane: "playhead" | "comparison") {
      let timer = 0;

      try {
        await Promise.race([
          device.queue.onSubmittedWorkDone(),
          new Promise<void>((_, reject) => {
            timer = window.setTimeout(reject, 2500);
          }),
        ]);
      } catch {
        report.errors.push(`${label}: GPU drain failed`);
      } finally {
        clearTimeout(timer);
      }

      const memory = (h: Handles<GPUTexture> | Handles<VideoFrame>) =>
        `${(h.peakBytes / mib).toFixed(2)}/${(h.bytes / mib).toFixed(2)}`;

      checkReleased(label);

      const textureLimit = lane === "comparison" ? 128 : 512;

      if (!textures.created || textures.peakBytes > textureLimit * mib)
        report.errors.push(
          `${label}: missing textures or exceeded ${textureLimit} MiB texture peak`,
        );

      if (workers.peak > 3) report.errors.push(`${label}: exceeded 3 simultaneous decoder workers`);

      if (frames.peak > frameLimit || frames.peakBytes > frameBytes)
        report.errors.push(
          `${label}: exceeded ${frameLimit} main VideoFrames or ${frameBytes / mib} MiB`,
        );

      if (peaks.tickets > ticketLimit)
        report.errors.push(
          `${label}: a playback worker had more than ${ticketLimit} delivered, uncredited frames`,
        );

      if (!scoped) {
        scoped = true;
        report.lines.push(
          "Memory scope: unit tests verify the admission ceilings, this run doesn't: per playback worker 12 frames/95.625 MiB in transfer+ring (playback-worker, -budget, -frames tests; 191.25 MiB pending+live untested), per GPU device 256/256/512 MiB compositing/scene/GLB (gpu-preview-resources test). Comparison 48 MiB is a bitmap/still cache, not GPU. Measured: main-thread peaks only; textures are unlabeled (no GPU categories), worker-internal frames unseen, worker byte sums diagnostic.",
        );
      }

      const mebibytes = (bytes: number) => (bytes / mib).toFixed(2);
      const sizes = `texture/frame peak/live MiB (RGBA8 equivalent) ${memory(textures)}, ${memory(frames)}`;
      const lanePeaks = `per worker: uncredited playback frames peak ${peaks.tickets}/${ticketLimit} (${mebibytes(peaks.ticketBytes)} MiB coded RGBA), seek+playback worker frames live incl. clones ${peaks.frames} (${mebibytes(peaks.frameBytes)} MiB); textures by format est. ${memory(formatted)} MiB, ${unknownTextures} unknown-format at 4 B/texel${unknownFormats.size ? ` (${[...unknownFormats].join(", ")})` : ""}`;
      report.lines.push(
        `${label} created/peak/live textures ${textures.summary()}, workers ${workers.summary()}, main VideoFrames ${frames.summary()}; ${sizes}; ${lanePeaks}`,
      );
      formatted.summary();
      unknownFormats.clear();
      unknownTextures = 0;

      for (const [worker, entry] of lanes)
        if (entry.terminated && !entry.frames.count) lanes.delete(worker);

      const current = [...lanes.values()];
      peaks.tickets = Math.max(0, ...current.map((entry) => entry.tickets));
      peaks.ticketBytes = Math.max(0, ...current.map((entry) => entry.ticketBytes));
      peaks.frames = Math.max(0, ...current.map((entry) => entry.frames.count));
      peaks.frameBytes = Math.max(0, ...current.map((entry) => entry.frames.bytes));
    },
  };
}

export type Probe = ReturnType<typeof instrument>;
