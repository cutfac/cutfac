import { layerBounds, type Scene } from "../../../src/core/composition.ts";
import type { PaintLayer } from "./composition-paint.ts";
import {
  GpuCompositor,
  acquireSharedGpuDevice,
  parseCssColor,
  type GpuCompositorOptions,
  type GpuContextHandle,
  type GpuFrameSpec,
  type GpuLayerSpec,
  type GpuRectUv,
} from "./gpu/index.ts";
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
  readonly fade: number;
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
      transform: fullFrame,
      fit: "cover",
    });
  }

  for (const entry of input.layers) {
    const bounds = layerBounds(entry.layer, entry.span, input.frame, input.width);
    const opacity = entry.layer.opacity ?? 1;

    if (entry.layer.kind === "box") {
      layers.push({
        kind: "rect",
        transform: {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          opacity,
        },
        fill: parseCssColor(entry.layer.color),
      });

      continue;
    }

    if (!entry.asset) continue;
    const bitmap = input.getBitmap(entry.asset.key);

    if (bitmap)
      layers.push({
        kind: "bitmap",
        cacheKey: entry.asset.key,
        source: bitmap,
        transform: {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          opacity,
        },
        fit: "stretch",
      });
  }

  if (input.fade < 1)
    return {
      width: input.width,
      height: input.height,
      background,
      layers,
      postFx: { fade: Math.max(0, Math.min(1, input.fade)) },
    };

  return { width: input.width, height: input.height, background, layers };
}

function compositorOptions(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  handle: GpuContextHandle,
  budget: number | undefined,
  onDeviceLost: (info: GPUDeviceLostInfo) => void,
): GpuCompositorOptions {
  const base: GpuCompositorOptions = {
    canvas,
    device: handle.device,
    adapterInfo: handle.adapterInfo,
    format: handle.preferredFormat,
    onDeviceLost,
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
  gpu: CompositionGpuSurface,
  canvas: HTMLCanvasElement,
  still: OffscreenCanvas,
): boolean {
  return gpu.backend === "webgpu" ? gpu.renderPoster(still) : draw2dPoster(canvas, still);
}

export class CompositionGpuSurface {
  #backend: PreviewBackend;
  #compositor: GpuCompositor | undefined;
  #surface: OffscreenCanvas | undefined;
  #disposed = false;
  readonly #canvas: HTMLCanvasElement;
  readonly #onReady: () => void;
  readonly #budget: number | undefined;

  get backend(): PreviewBackend {
    return this.#backend;
  }

  constructor(canvas: HTMLCanvasElement, onReady: () => void, textureBudgetBytes?: number) {
    this.#canvas = canvas;
    this.#onReady = onReady;
    this.#budget = textureBudgetBytes;

    if (!globalThis.navigator?.gpu || !globalThis.OffscreenCanvas) {
      this.#backend = "2d";

      return;
    }

    this.#backend = "pending";
    void this.#connect();
  }

  async #connect() {
    const surface = new OffscreenCanvas(1, 1);
    const handle = await acquireSharedGpuDevice();

    if (this.#disposed || !handle) {
      this.#backend = "2d";

      return;
    }

    const compositor = await GpuCompositor.create(
      compositorOptions(surface, handle, this.#budget, this.#lost),
    );

    if (this.#disposed) {
      compositor?.dispose();

      return;
    }

    if (!compositor) {
      this.#backend = "2d";

      return;
    }

    if (compositor.isLost) {
      compositor.dispose();
      this.#backend = "2d";

      return;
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
    void this.#connect();
  }

  #lost = () => {
    if (this.#disposed) return;
    this.#compositor?.dispose();
    this.#compositor = undefined;
    this.#surface = undefined;
    this.#backend = "2d";
    this.#onReady();
  };

  renderPoster(still: OffscreenCanvas): boolean {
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

    return rendered && this.#present(surface);
  }

  render(input: CompositionPaintInput): boolean {
    const compositor = this.#compositor;
    const surface = this.#surface;

    if (this.#backend !== "webgpu" || !compositor || !surface) return false;

    const rendered = compositor.renderFrame(
      buildCompositionGpuFrame(input),
      input.pixelWidth,
      input.pixelHeight,
    );

    return rendered && this.#present(surface);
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
  }
}
