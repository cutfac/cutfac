import { layerTransform, type Scene, type Visual } from "../../../src/core/composition.ts";
import type { PaintLayer } from "./composition-paint.ts";
import type { PreviewPressure } from "./gpu/gpu-preview-resources.ts";
import {
  GpuCompositor,
  acquireSharedGpuDevice,
  parseCssColor,
  type GpuCompositorOptions,
  type GpuContextHandle,
  type GpuFrameSpec,
  type GpuLayerSpec,
  type GpuRectLayer,
  type GpuRectUv,
  type GpuTransform2D,
} from "./gpu/index.ts";
import type { PreviewRole } from "./preview-priority.ts";
import type { ScrubTile } from "./scrub-preview.ts";

export type PreviewBackend = "pending" | "webgpu" | "2d";

export interface CompositionPaintInput {
  readonly width: number;
  readonly height: number;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly scene: Scene;
  readonly frame: number;
  readonly layers: readonly PaintLayer[];
  readonly getBitmap: (key: string) => ImageBitmap | undefined;
  readonly cached?: OffscreenCanvas;
  readonly scrub?: ScrubTile;
  readonly video?: HTMLVideoElement | VideoFrame;
  readonly textures?: ReadonlyMap<string, GPUTexture>;
  readonly fade: number;
}

function rect(layer: Extract<Visual, { kind: "box" }>, transform: GpuTransform2D): GpuRectLayer {
  const { gradient, border, shadow, radius } = layer;
  const fill = parseCssColor(layer.color);
  const shade = shadow && parseCssColor(shadow.color);

  return {
    kind: "rect",
    transform,
    fill,
    ...(radius !== undefined && { cornerRadius: radius }),
    ...(gradient && {
      gradient: {
        startColor: fill,
        endColor: parseCssColor(gradient.to),
        angleRad: (gradient.angle ?? 0) * (Math.PI / 180),
      },
    }),
    ...(border && { border: { color: parseCssColor(border.color), width: border.width } }),
    ...(shadow &&
      shade && {
        shadow: {
          offsetX: shadow.offsetX ?? 0,
          offsetY: shadow.offsetY ?? 0,
          blur: shadow.blur,
          color: [shade[0], shade[1], shade[2], shade[3] * (shadow.opacity ?? 1)],
        },
      }),
  };
}

export function buildCompositionGpuFrame(input: CompositionPaintInput): GpuFrameSpec {
  const background = parseCssColor(input.scene.background);
  const layers: GpuLayerSpec[] = [];
  const fullFrame = { x: 0, y: 0, width: input.width, height: input.height };

  if (input.cached) {
    layers.push({
      kind: "bitmap",
      source: input.cached,
      transform: fullFrame,
      fit: "stretch",
    });
  } else if (input.scrub) {
    const { image, cell, width: cellW, height: cellH, columns } = input.scrub;
    const imgW = "naturalWidth" in image ? image.naturalWidth : image.width;
    const imgH = "naturalHeight" in image ? image.naturalHeight : image.height;

    if (imgW > 0 && imgH > 0 && cellW > 0 && cellH > 0 && columns > 0) {
      const col = cell % columns;
      const row = Math.floor(cell / columns);

      const srcRect: GpuRectUv = {
        u0: (col * cellW) / imgW,
        v0: (row * cellH) / imgH,
        u1: ((col + 1) * cellW) / imgW,
        v1: ((row + 1) * cellH) / imgH,
      };

      layers.push({
        kind: "bitmap",
        source: image,
        transform: fullFrame,
        fit: "cover",
        srcRect,
      });
    }
  } else if (input.video) {
    layers.push({
      kind: "video",
      source: input.video,
      colorConversion: "canvas",
      transform: fullFrame,
      fit: "cover",
    });
  }

  if (input.scene.video && !layers.length) throw new Error(`Missing video for ${input.scene.id}`);
  const rendered3d = new Set<string>();

  for (const { layer, span, asset } of input.layers) {
    if (input.frame < span.from || input.frame >= span.until) continue;
    const transform = layerTransform(layer, span, input.frame, input.width);

    if (layer.kind === "box") {
      layers.push(rect(layer, transform));

      continue;
    }

    if (layer.kind === "scene3d") {
      if (layer.opacity === 0) continue;
      const texture = input.textures?.get(layer.id);

      if (!texture) throw new Error(`Missing 3D texture for ${layer.id}`);
      layers.push({ kind: "texture", texture, transform, fit: "stretch" });
      rendered3d.add(layer.id);

      continue;
    }

    const source = asset && input.getBitmap(asset.key);

    if (!asset || !source) {
      if (layer.opacity === 0) continue;
      throw new Error(`Missing bitmap for ${layer.id}`);
    }

    layers.push({
      kind: "bitmap",
      cacheKey: asset.key,
      source,
      transform,
      fit: layer.kind === "image" ? (layer.fit ?? "stretch") : "stretch",
      ...(layer.kind === "image" && layer.radius !== undefined && { cornerRadius: layer.radius }),
    });
  }

  for (const layer of input.scene.layers) {
    if (
      layer.kind === "scene3d" &&
      layer.opacity !== 0 &&
      (layer.from ?? 0) <= input.frame &&
      input.frame < (layer.until ?? input.scene.frames) &&
      !rendered3d.has(layer.id)
    )
      throw new Error(`Missing 3D layer ${layer.id}`);
  }

  const { grade, blur } = input.scene;
  const frame = { width: input.width, height: input.height, background, layers };

  if (!grade && blur === undefined && input.fade >= 1) return frame;

  return {
    ...frame,
    postFx: {
      ...(grade && { grade }),
      ...(blur && { blur }),
      ...(input.fade < 1 && { fade: Math.max(0, input.fade) }),
    },
  };
}

function compositorOptions(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  handle: GpuContextHandle,
  budget: number | undefined,
  onDeviceLost: (info: GPUDeviceLostInfo) => void,
  previewRole: PreviewRole,
): GpuCompositorOptions {
  const base: GpuCompositorOptions = {
    canvas,
    device: handle.device,
    adapterInfo: handle.adapterInfo,
    format: handle.preferredFormat,
    onDeviceLost,
    previewRole,
  };

  if (budget === undefined) return base;

  return { ...base, textureBudgetBytes: budget };
}

function draw2dPoster(canvas: HTMLCanvasElement, still: OffscreenCanvas): boolean {
  canvas.width = still.width;
  canvas.height = still.height;
  const ctx = canvas.getContext("2d", { alpha: false });

  if (!ctx) return false;
  ctx.drawImage(still, 0, 0);

  return true;
}

export function drawCompositionPoster(
  gpu: CompositionGpuSurface | undefined,
  canvas: HTMLCanvasElement,
  still: OffscreenCanvas,
): boolean {
  return gpu?.backend === "webgpu" ? gpu.renderPoster(still) : draw2dPoster(canvas, still);
}

export class CompositionGpuSurface {
  #backend: PreviewBackend;
  #compositor: GpuCompositor | undefined;
  #surface: OffscreenCanvas | undefined;
  #disposed = false;
  #pressure: PreviewPressure | undefined;
  readonly #canvas: HTMLCanvasElement;
  readonly #onReady: () => void;
  readonly #budget: number | undefined;

  get backend(): PreviewBackend {
    return this.#backend;
  }

  get device() {
    return this.#compositor?.device;
  }

  get pressure(): PreviewPressure | undefined {
    return this.#pressure;
  }

  constructor(
    canvas: HTMLCanvasElement,
    onReady: () => void,
    textureBudgetBytes?: number,
    private readonly role: PreviewRole = "playhead",
  ) {
    this.#canvas = canvas;
    this.#onReady = onReady;
    this.#budget = textureBudgetBytes;

    if (!globalThis.navigator?.gpu || !globalThis.OffscreenCanvas) {
      this.#backend = "2d";

      return;
    }

    this.#backend = "pending";
    void this.#connect().catch(this.#lost);
  }

  async #connect() {
    const surface = new OffscreenCanvas(1, 1);
    const handle = await acquireSharedGpuDevice();

    if (this.#disposed) return;

    if (!handle) return this.#lost();

    const compositor = await GpuCompositor.create(
      compositorOptions(surface, handle, this.#budget, this.#lost, this.role),
    );

    if (this.#disposed) {
      compositor?.dispose();

      return;
    }

    if (!compositor || compositor.isLost) {
      compositor?.dispose();

      return this.#lost();
    }

    this.#surface = surface;
    this.#compositor = compositor;
    this.#backend = "webgpu";
    this.#onReady();
  }

  retry(): void {
    if (
      this.#disposed ||
      this.#backend !== "2d" ||
      !globalThis.navigator?.gpu ||
      !globalThis.OffscreenCanvas
    )
      return;

    this.#backend = "pending";
    void this.#connect().catch(this.#lost);
  }

  #lost = () => {
    if (this.#disposed || this.#backend === "2d") return;
    this.#compositor?.dispose();
    this.#compositor = undefined;
    this.#surface = undefined;
    this.#backend = "2d";
    this.#onReady();
  };

  renderPoster(still: OffscreenCanvas): boolean {
    this.#pressure = undefined;
    const compositor = this.#compositor;
    const surface = this.#surface;

    if (this.#backend !== "webgpu" || !compositor || !surface) return false;

    const rendered = compositor.renderFrame(
      {
        width: still.width,
        height: still.height,
        background: [0, 0, 0, 1],
        layers: [
          {
            kind: "bitmap",
            source: still,
            transform: { x: 0, y: 0, width: still.width, height: still.height },
            fit: "stretch",
          },
        ],
      },
      still.width,
      still.height,
    );

    this.#pressure = compositor.pressure;

    return rendered && this.#present(surface);
  }

  render(input: CompositionPaintInput): boolean {
    this.#pressure = undefined;
    const compositor = this.#compositor;
    const surface = this.#surface;

    if (this.#backend !== "webgpu" || !compositor || !surface) return false;

    try {
      const rendered = compositor.renderFrame(
        buildCompositionGpuFrame(input),
        input.pixelWidth,
        input.pixelHeight,
      );

      this.#pressure = compositor.pressure;

      return rendered && this.#present(surface);
    } catch {
      return false;
    }
  }

  #present(surface: OffscreenCanvas): boolean {
    const ctx = this.#canvas.getContext("2d", { alpha: false });

    if (!ctx) return false;

    if (this.#canvas.width !== surface.width) this.#canvas.width = surface.width;

    if (this.#canvas.height !== surface.height) this.#canvas.height = surface.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(surface, 0, 0);

    return true;
  }

  dispose(): void {
    this.#disposed = true;
    this.#compositor?.dispose();
    this.#compositor = undefined;
    this.#surface = undefined;
    this.#backend = "2d";
  }
}
