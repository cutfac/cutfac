import { GpuBitmapTextureCache } from "./gpu-device";
import { PreviewPressure, type PreviewResources } from "./gpu-preview-resources";
import type { GpuFrameSpec, GpuVideoLayer } from "./gpu-types";

declare const GPUTextureUsage: {
  readonly COPY_SRC: GPUTextureUsageFlags;
  readonly COPY_DST: GPUTextureUsageFlags;
  readonly TEXTURE_BINDING: GPUTextureUsageFlags;
  readonly RENDER_ATTACHMENT: GPUTextureUsageFlags;
};

interface Conversion {
  readonly ctx: OffscreenCanvasRenderingContext2D;
  readonly release: (() => void) | undefined;
}

function conversionScale(
  layer: GpuVideoLayer,
  spec: GpuFrameSpec,
  width: number,
  height: number,
  canvas: HTMLCanvasElement | OffscreenCanvas,
  limit: number,
) {
  const { transform, srcRect } = layer;
  const du = srcRect ? srcRect.u1 - srcRect.u0 : 1;
  const dv = srcRect ? srcRect.v1 - srcRect.v0 : 1;
  const x = (transform.width * Math.abs(transform.scaleX ?? 1) * canvas.width) / spec.width;
  const y = (transform.height * Math.abs(transform.scaleY ?? 1) * canvas.height) / spec.height;
  const fit = layer.fit === "contain" ? Math.min : Math.max;

  const scale =
    canvas.width >= spec.width && canvas.height >= spec.height
      ? 1
      : fit(x / (width * du), y / (height * dv));

  return Math.min(
    1,
    scale,
    limit / Math.max(width, height),
    Math.sqrt((4096 * 2160) / (width * height)),
  );
}

export class GpuFrameResources {
  readonly cache: GpuBitmapTextureCache;
  readonly #targets = new Map<number, GPUTexture>();
  readonly #charges = new WeakMap<GPUTexture, () => void>();
  readonly #transient: GPUTexture[] = [];
  readonly #video: Conversion[] = [];
  #videos = 0;
  #lastLevel = -1;
  #output: (() => void) | undefined;

  constructor(
    private readonly device: GPUDevice,
    private readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    private readonly format: GPUTextureFormat,
    private readonly preview: PreviewResources | undefined,
    budget: number | undefined,
  ) {
    this.cache = new GpuBitmapTextureCache(budget, preview);
  }

  begin(width: number, height: number) {
    this.cache.beginFrame();
    this.#videos = 0;
    this.#lastLevel = -1;
    const { canvas } = this;

    if (this.preview && (!this.#output || canvas.width !== width || canvas.height !== height)) {
      this.#output?.();
      this.#output = this.preview.reserve(
        "frame",
        width * height * (this.format === "rgba16float" ? 8 : 4),
      );
    }

    if (canvas.width !== width) canvas.width = width;

    if (canvas.height !== height) canvas.height = height;
  }

  #texture(width: number, height: number, format: GPUTextureFormat, usage: GPUTextureUsageFlags) {
    const release = this.preview?.reserve(
      "frame",
      width * height * (format === "rgba16float" ? 8 : 4),
    );

    try {
      const texture = this.device.createTexture({ size: [width, height], format, usage });

      if (release) this.#charges.set(texture, release);

      return texture;
    } catch (error) {
      release?.();
      throw error;
    }
  }

  #destroy(texture: GPUTexture) {
    texture.destroy();
    this.#charges.get(texture)?.();
  }

  target(level: number, width: number, height: number) {
    this.#lastLevel = Math.max(this.#lastLevel, level);
    let texture = this.#targets.get(level);

    if (!texture || texture.width !== width || texture.height !== height) {
      if (texture) {
        this.#targets.delete(level);
        this.#destroy(texture);
      }

      texture = this.#texture(
        width,
        height,
        this.format,
        GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC,
      );
      this.#targets.set(level, texture);
    }

    return texture.createView();
  }

  // Chromium's external-texture path differs from drawImage for HDR and BT.601.
  convert(layer: GpuVideoLayer, spec: GpuFrameSpec, width: number, height: number) {
    const scale = this.preview
      ? conversionScale(
          layer,
          spec,
          width,
          height,
          this.canvas,
          this.device.limits.maxTextureDimension2D,
        )
      : 1;

    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const index = this.#videos++;
    let surface = this.#video[index];

    if (!surface || surface.ctx.canvas.width !== w || surface.ctx.canvas.height !== h) {
      surface?.release?.();
      const release = this.preview?.reserve("frame", w * h * 4);

      try {
        const ctx =
          surface?.ctx ?? new OffscreenCanvas(w, h).getContext("2d", { colorSpace: "srgb" });

        if (!ctx) throw new Error("Video color conversion unavailable");

        if (ctx.canvas.width !== w) ctx.canvas.width = w;

        if (ctx.canvas.height !== h) ctx.canvas.height = h;
        surface = { ctx, release };
        this.#video[index] = surface;
      } catch (error) {
        release?.();
        throw error;
      }
    }

    const { ctx } = surface;
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(layer.source, 0, 0, w, h);

    return this.cache.getOrUpload(this.device, ctx.canvas).createView();
  }

  copyVideo(source: HTMLVideoElement | VideoFrame, width: number, height: number) {
    try {
      const texture = this.#texture(
        width,
        height,
        "rgba8unorm",
        GPUTextureUsage.COPY_DST |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.RENDER_ATTACHMENT,
      );

      this.#transient.push(texture);
      this.device.queue.copyExternalImageToTexture(
        { source },
        { texture, premultipliedAlpha: true },
        [width, height],
      );

      return texture.createView();
    } catch (error) {
      if (error instanceof PreviewPressure) throw error;

      return undefined;
    }
  }

  end() {
    this.cache.endFrame();

    for (const texture of this.#transient) this.#destroy(texture);
    this.#transient.length = 0;

    if (this.preview) this.#trim(this.#videos, this.#lastLevel);
  }

  #trim(videos: number, level: number) {
    while (this.#video.length > videos) {
      const { ctx, release } = this.#video.pop()!;

      this.cache.forget(ctx.canvas);
      ctx.canvas.width = 0;
      release?.();
    }

    if (this.#targets.size <= level + 1) return;

    for (const [index, texture] of this.#targets) {
      if (index <= level) continue;
      this.#targets.delete(index);
      this.#destroy(texture);
    }
  }

  dispose() {
    this.cache.dispose();
    this.#trim(0, -1);
    this.#output?.();
    this.#output = undefined;
  }
}
