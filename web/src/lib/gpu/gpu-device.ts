import type { PreviewResources } from "./gpu-preview-resources";
import type { GpuAdapterSummary, GpuBitmapSource } from "./gpu-types";

// TS 7.0.2 ships the flag types but omits WebGPU's runtime constant namespaces.
declare const GPUTextureUsage: {
  readonly COPY_DST: GPUTextureUsageFlags;
  readonly TEXTURE_BINDING: GPUTextureUsageFlags;
  readonly RENDER_ATTACHMENT: GPUTextureUsageFlags;
};

export interface GpuContextHandle {
  readonly device: GPUDevice;
  readonly adapterInfo: GpuAdapterSummary;
  readonly preferredFormat: GPUTextureFormat;
}

export function readAdapterSummary(adapter: GPUAdapter): GpuAdapterSummary {
  return readAdapterInfo(adapter.info);
}

export function readAdapterInfo(info: GPUAdapterInfo | undefined): GpuAdapterSummary {
  return {
    vendor: info?.vendor ?? "",
    architecture: info?.architecture ?? "",
    device: info?.device ?? "",
    description: info?.description ?? "",
    isFallbackAdapter: info?.isFallbackAdapter ?? false,
  };
}

export async function createDedicatedGpuDevice(): Promise<GpuContextHandle | undefined> {
  try {
    const gpu = globalThis.navigator?.gpu;

    if (!gpu) return;
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });

    if (!adapter) return;
    const adapterInfo = readAdapterSummary(adapter);
    const preferredFormat = gpu.getPreferredCanvasFormat();
    const device = await adapter.requestDevice();

    return { device, adapterInfo, preferredFormat };
  } catch {
    return;
  }
}

let shared: Promise<GpuContextHandle | undefined> | undefined;

type LostHandler = (info: GPUDeviceLostInfo) => void;

class DeviceLoss {
  readonly handlers = new Set<LostHandler>();
  info: GPUDeviceLostInfo | undefined;

  constructor(device: GPUDevice) {
    void device.lost.then((info) => {
      this.info = info;

      for (const handler of this.handlers) handler(info);
      this.handlers.clear();
    });
  }
}

const losses = new WeakMap<GPUDevice, DeviceLoss>();

export function watchDeviceLoss(device: GPUDevice, handler: LostHandler) {
  const loss = losses.get(device) ?? new DeviceLoss(device);
  losses.set(device, loss);
  const { info } = loss;

  if (info) handler(info);
  else loss.handlers.add(handler);

  return () => loss.handlers.delete(handler);
}

export function acquireSharedGpuDevice(): Promise<GpuContextHandle | undefined> {
  if (shared) return shared;
  const probe = createDedicatedGpuDevice();
  shared = probe;
  void probe.then(async (handle) => {
    if (handle) await handle.device.lost;

    if (shared === probe) shared = undefined;
  });

  return probe;
}

type CacheKey = string | symbol;

export class GpuBitmapTextureCache {
  private readonly entries = new Map<CacheKey, GPUTexture>();
  private readonly keys = new WeakMap<GpuBitmapSource, symbol>();
  private readonly imageUrls = new WeakMap<GPUTexture, string>();
  private readonly charges = new WeakMap<GPUTexture, () => void>();
  private readonly retired: GPUTexture[] = [];
  private bytes = 0;
  private device: GPUDevice | undefined;
  private recording = false;

  constructor(
    private readonly budgetBytes = 128 * 1024 * 1024,
    private readonly preview?: PreviewResources,
  ) {}

  // Textures referenced by an unsubmitted command buffer must survive LRU eviction.
  beginFrame() {
    this.recording = true;
  }

  endFrame() {
    this.recording = false;

    for (const texture of this.retired) this.destroy(texture);
    this.retired.length = 0;
    this.trim(0);
  }

  private evict(key: CacheKey, texture: GPUTexture) {
    this.entries.delete(key);
    this.bytes -= texture.width * texture.height * 4;

    if (this.recording) this.retired.push(texture);
    else this.destroy(texture);
  }

  private destroy(texture: GPUTexture) {
    texture.destroy();
    this.charges.get(texture)?.();
  }

  private trim(keep: number) {
    for (const [key, texture] of this.entries) {
      if (this.bytes <= this.budgetBytes || this.entries.size <= keep) break;
      this.evict(key, texture);
    }
  }

  getOrUpload(device: GPUDevice, source: GpuBitmapSource, cacheKey?: string): GPUTexture {
    if (this.device && this.device !== device) this.clear();
    this.device = device;
    const width = "naturalWidth" in source ? source.naturalWidth : source.width;
    const height = "naturalHeight" in source ? source.naturalHeight : source.height;

    if (!width || !height) throw new RangeError("Bitmap has no pixels");
    let key: CacheKey;

    if (cacheKey === undefined) {
      key = this.keys.get(source) ?? Symbol();
      this.keys.set(source, key);
    } else {
      key = cacheKey;
    }

    let texture = this.entries.get(key);

    if (texture && (texture.width !== width || texture.height !== height)) {
      this.evict(key, texture);
      texture = undefined;
    }

    const imageUrl = "currentSrc" in source ? source.currentSrc : undefined;

    if (!texture) {
      const release = this.preview?.reserve("frame", width * height * 4);

      try {
        texture = device.createTexture({
          size: [width, height],
          format: "rgba8unorm",
          usage:
            GPUTextureUsage.COPY_DST |
            GPUTextureUsage.TEXTURE_BINDING |
            GPUTextureUsage.RENDER_ATTACHMENT,
        });
      } catch (error) {
        release?.();
        throw error;
      }

      if (release) this.charges.set(texture, release);
      this.bytes += width * height * 4;
    } else {
      this.entries.delete(key);
      this.entries.set(key, texture);

      const mutable = cacheKey === undefined && "getContext" in source;

      if (!mutable && this.imageUrls.get(texture) === imageUrl) return texture;
    }

    this.entries.set(key, texture);

    try {
      device.queue.copyExternalImageToTexture({ source }, { texture, premultipliedAlpha: true }, [
        width,
        height,
      ]);
    } catch (error) {
      this.evict(key, texture);
      throw error;
    }

    if (imageUrl !== undefined) this.imageUrls.set(texture, imageUrl);
    else this.imageUrls.delete(texture);

    this.trim(1);

    return texture;
  }

  forget(canvas: OffscreenCanvas) {
    const key = this.keys.get(canvas);

    if (!key) return;
    const texture = this.entries.get(key);

    if (texture) this.evict(key, texture);
    this.keys.delete(canvas);
  }

  clear() {
    for (const [key, texture] of this.entries) this.evict(key, texture);
    this.device = undefined;
  }

  dispose() {
    this.clear();
    this.endFrame();
  }
}
