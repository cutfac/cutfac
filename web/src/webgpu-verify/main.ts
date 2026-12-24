import { defineScene, placement } from "../../../src/core/composition.ts";
import { CompositionGpuSurface } from "../lib/composition-gpu.ts";
import type { PaintLayer } from "../lib/composition-paint.ts";
import {
  GpuCompositor,
  GpuVideoExporter,
  type GpuAdapterSummary,
  type GpuExportStats,
  type GpuFrameSpec,
  type GpuLayerSpec,
} from "../lib/gpu/index.ts";

// TS 7.0.2 ships the flag types but omits the WebGPU constant namespace.
declare const GPUTextureUsage: {
  readonly COPY_DST: GPUTextureUsageFlags;
  readonly TEXTURE_BINDING: GPUTextureUsageFlags;
};

const DEFAULT_WIDTH = 1920,
  DEFAULT_HEIGHT = 1080,
  DEFAULT_FRAMES = 60,
  DEFAULT_FPS = 30,
  WARMUP_FRAMES = 5,
  BENCHMARK_FRAMES = 30,
  FADE_FRAMES = 8,
  SOURCE_SIZE = 256,
  SIDE_LAYER_SIZE = 300,
  SAMPLE_WIDTH = 240,
  SAMPLE_HEIGHT = 135,
  HERO_WIDTH = 720,
  HERO_HEIGHT = 420,
  EDGE_INSET = 110,
  BASE64_CHUNK = 32 * 1024,
  INTEGRATION_WIDTH = 320,
  INTEGRATION_HEIGHT = 180,
  INTEGRATION_TIMEOUT_MS = 5000;

export interface RunOptions {
  readonly width?: number;
  readonly height?: number;
  readonly frames?: number;
  readonly fps?: number;
}

export interface VerifyResult {
  readonly adapter: GpuAdapterSummary;
  readonly previewBench: {
    readonly frames: number;
    readonly totalMs: number;
    readonly avgRenderMs: number;
  };
  readonly pixelCheck: {
    readonly centerRgba: ReadonlyArray<number>;
    readonly cornerRgba: ReadonlyArray<number>;
    readonly nonBlackRatio: number;
    readonly lumaStdDev: number;
    readonly passed: boolean;
  };
  readonly previewIntegration: {
    readonly backend: string;
    readonly passed: boolean;
    readonly centerRgba: ReadonlyArray<number>;
  };
  readonly exportStats: GpuExportStats;
  readonly mp4Base64: string;
}

type FrameBuilder = (index: number, includeGpuTexture: boolean) => GpuFrameSpec;

type Rgba = readonly [number, number, number, number];

type RunState =
  | { readonly state: "pending" }
  | { readonly state: "done"; readonly value: string }
  | { readonly state: "error"; readonly error: string };

let runState: RunState = { state: "pending" };

function createSyntheticBitmap(): Promise<ImageBitmap> {
  const canvas = new OffscreenCanvas(SOURCE_SIZE, SOURCE_SIZE);
  const context = canvas.getContext("2d");

  if (context === null) throw new Error("2D context unavailable for synthetic bitmap");
  const gradient = context.createLinearGradient(0, 0, SOURCE_SIZE, SOURCE_SIZE);

  gradient.addColorStop(0, "#ffd166");
  gradient.addColorStop(0.5, "#ef476f");
  gradient.addColorStop(1, "#118ab2");
  context.fillStyle = gradient;
  context.fillRect(0, 0, SOURCE_SIZE, SOURCE_SIZE);
  context.fillStyle = "rgba(255, 255, 255, 0.92)";
  context.fillRect(64, 96, 128, 32);
  context.fillStyle = "rgba(8, 15, 30, 0.85)";
  context.fillRect(96, 64, 48, 128);

  return createImageBitmap(canvas);
}

function createProceduralTexture(device: GPUDevice): GPUTexture {
  const size = SOURCE_SIZE;
  const pixels = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const offset = (y * size + x) * 4;
      const checker = ((x >> 5) + (y >> 5)) & 1;
      const u = x / (size - 1);
      const v = y / (size - 1);
      const red = checker === 0 ? 40 + 215 * u : 255 - 190 * v;
      const green = checker === 0 ? 90 + 165 * v : 70 + 185 * u;
      const blue = checker === 0 ? 245 - 120 * u : 150 + 105 * v;

      pixels[offset] = Math.round(red);
      pixels[offset + 1] = Math.round(green);
      pixels[offset + 2] = Math.round(blue);
      pixels[offset + 3] = 255;
    }
  }

  const texture = device.createTexture({
    size: [size, size],
    format: "rgba8unorm",
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });

  device.queue.writeTexture({ texture }, pixels, { bytesPerRow: size * 4, rowsPerImage: size }, [
    size,
    size,
  ]);

  return texture;
}

function createFrameBuilder(
  width: number,
  height: number,
  total: number,
  bitmap: ImageBitmap,
  texture: GPUTexture,
): FrameBuilder {
  const heroX = (width - HERO_WIDTH) / 2;
  const heroY = (height - HERO_HEIGHT) / 2;
  const sideX = width - SIDE_LAYER_SIZE - EDGE_INSET;

  return (index, includeGpuTexture) => {
    const t = total <= 1 ? 0 : index / (total - 1);
    const phase = t * Math.PI * 2;
    const ramp = total >= FADE_FRAMES * 2 ? FADE_FRAMES : 0;
    const fade = ramp === 0 ? 1 : Math.min(1, (index + 1) / ramp, (total - index) / ramp);

    const hero: GpuLayerSpec = {
      kind: "rect",
      transform: {
        x: heroX,
        y: heroY,
        width: HERO_WIDTH,
        height: HERO_HEIGHT,
        rotation: -0.25 + 0.5 * t,
        scaleX: 0.94 + 0.12 * Math.sin(phase),
        scaleY: 0.94 + 0.12 * Math.sin(phase + Math.PI / 4),
      },
      fill: [0.32, 0.34, 0.72, 1],
      gradient: {
        startColor: [0.24, 0.36, 0.96, 1],
        endColor: [0.96, 0.32, 0.48, 1],
        angleRad: phase * 0.5,
      },
      cornerRadius: 44,
      border: { width: 6, color: [1, 1, 1, 0.85] },
      shadow: { offsetX: 0, offsetY: 28, blur: 36, color: [0, 0, 0, 0.65] },
    };

    const accent: GpuLayerSpec = {
      kind: "rect",
      transform: {
        x: 96,
        y: 96,
        width: 360,
        height: 160,
        rotation: 0.06 * Math.sin(phase),
        opacity: 0.96,
      },
      fill: [0.12, 0.78, 0.72, 1],
      cornerRadius: 80,
      border: { width: 4, color: [1, 1, 1, 0.6] },
      shadow: { offsetX: 0, offsetY: 12, blur: 18, color: [0, 0, 0, 0.45] },
    };

    const bitmapLayer: GpuLayerSpec = {
      kind: "bitmap",
      source: bitmap,
      transform: {
        x: sideX,
        y: EDGE_INSET,
        width: SIDE_LAYER_SIZE,
        height: SIDE_LAYER_SIZE,
        rotation: 0.16 + 0.12 * Math.sin(phase + 0.6),
        opacity: 0.92,
      },
      cornerRadius: 24,
    };

    const layers: GpuLayerSpec[] = [hero, accent, bitmapLayer];

    if (includeGpuTexture) {
      layers.push({
        kind: "texture",
        texture,
        transform: {
          x: sideX,
          y: height - SIDE_LAYER_SIZE - EDGE_INSET,
          width: SIDE_LAYER_SIZE,
          height: SIDE_LAYER_SIZE,
          rotation: -0.14 + 0.14 * Math.sin(phase + 1.4),
          opacity: 0.95,
        },
        cornerRadius: 20,
      });
    }

    return {
      width,
      height,
      background: [0.06, 0.08, 0.14, 1],
      layers,
      postFx: {
        grade: {
          exposure: 0.1,
          contrast: 1.08,
          saturation: 1.15,
          temperature: 0.08,
          tint: -0.04,
          vignette: 0.22,
        },
        blur: { radius: 3 },
        fade,
      },
    };
  };
}

function sampleCanvas(source: HTMLCanvasElement | OffscreenCanvas, width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");

  if (context === null) throw new Error("2D sampling context unavailable");
  context.drawImage(source, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const pixelCount = width * height;
  let nonBlack = 0;
  let lumaSum = 0;
  let lumaSquareSum = 0;

  for (let offset = 0; offset < pixelCount * 4; offset += 4) {
    const red = data[offset] ?? 0;
    const green = data[offset + 1] ?? 0;
    const blue = data[offset + 2] ?? 0;
    const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;

    if (red > 12 || green > 12 || blue > 12) nonBlack++;
    lumaSum += luma;
    lumaSquareSum += luma * luma;
  }

  const mean = lumaSum / pixelCount;
  const lumaStdDev = Math.sqrt(Math.max(0, lumaSquareSum / pixelCount - mean * mean));

  const rgbaAt = (x: number, y: number): Rgba => {
    const offset =
      (Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) * 4;

    return [data[offset] ?? 0, data[offset + 1] ?? 0, data[offset + 2] ?? 0, data[offset + 3] ?? 0];
  };

  return { nonBlackRatio: nonBlack / pixelCount, lumaStdDev, rgbaAt };
}

function samplePixelCheck(stage: HTMLCanvasElement): VerifyResult["pixelCheck"] {
  const sample = sampleCanvas(stage, SAMPLE_WIDTH, SAMPLE_HEIGHT);
  const centerRgba = sample.rgbaAt(Math.floor(SAMPLE_WIDTH / 2), Math.floor(SAMPLE_HEIGHT / 2));
  const cornerRgba = sample.rgbaAt(0, 0);
  const passed = sample.nonBlackRatio > 0.5 && sample.lumaStdDev > 10;

  return {
    centerRgba,
    cornerRgba,
    nonBlackRatio: sample.nonBlackRatio,
    lumaStdDev: sample.lumaStdDev,
    passed,
  };
}

async function runPreviewIntegration(
  bitmap: ImageBitmap,
): Promise<VerifyResult["previewIntegration"]> {
  const canvas = document.createElement("canvas");

  canvas.width = INTEGRATION_WIDTH;
  canvas.height = INTEGRATION_HEIGHT;
  const surface = new CompositionGpuSurface(canvas, () => {});

  try {
    const started = performance.now();

    while (surface.backend === "pending" && performance.now() - started < INTEGRATION_TIMEOUT_MS)
      await new Promise((resolve) => setTimeout(resolve, 10));

    const backend = surface.backend;

    if (backend !== "webgpu") return { backend, passed: false, centerRgba: [0, 0, 0, 0] };

    const scene = defineScene({
      id: "verify-scene",
      frames: 24,
      background: "#16223c",
      layers: [
        { kind: "box", id: "box", x: 96, y: 90, width: 120, height: 96, color: "#ff3366" },
        { kind: "image", id: "bitmap", src: "verify.png", x: 244, y: 90, width: 100, height: 100 },
      ],
    });

    const layers: PaintLayer[] = scene.layers.map((layer) => ({
      layer,
      span: placement(layer, scene.frames),
      asset:
        layer.kind === "image"
          ? { key: "verify-bitmap", url: "about:blank", width: SOURCE_SIZE, height: SOURCE_SIZE }
          : undefined,
    }));

    const rendered = surface.render({
      width: INTEGRATION_WIDTH,
      height: INTEGRATION_HEIGHT,
      pixelWidth: INTEGRATION_WIDTH,
      pixelHeight: INTEGRATION_HEIGHT,
      scene,
      frame: 0,
      layers,
      getBitmap: (key) => (key === "verify-bitmap" ? bitmap : undefined),
      fade: 1,
    });

    if (!rendered) return { backend, passed: false, centerRgba: [0, 0, 0, 0] };
    const before = sampleCanvas(canvas, INTEGRATION_WIDTH, INTEGRATION_HEIGHT);
    const beforeCenter = before.rgbaAt(96, 90);
    const beforeBitmap = before.rgbaAt(274, 120);

    surface.dispose();
    const after = sampleCanvas(canvas, INTEGRATION_WIDTH, INTEGRATION_HEIGHT);
    const afterCenter = after.rgbaAt(96, 90);
    const afterBitmap = after.rgbaAt(274, 120);

    const persisted =
      beforeCenter.join() === afterCenter.join() && beforeBitmap.join() === afterBitmap.join();

    const drawn =
      before.nonBlackRatio > 0.5 &&
      beforeCenter[0] > 180 &&
      beforeCenter[1] < 120 &&
      beforeBitmap[1] > 90 &&
      beforeBitmap[2] > 130;

    return {
      backend,
      passed: drawn && persisted && after.nonBlackRatio > 0.5,
      centerRgba: afterCenter,
    };
  } finally {
    surface.dispose();
  }
}

function encodeBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];

  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK)));
  }

  return btoa(chunks.join(""));
}

export async function run(options?: RunOptions): Promise<VerifyResult> {
  const width = options?.width ?? DEFAULT_WIDTH;
  const height = options?.height ?? DEFAULT_HEIGHT;
  const frames = options?.frames ?? DEFAULT_FRAMES;
  const fps = options?.fps ?? DEFAULT_FPS;

  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0)
    throw new RangeError("width and height must be positive integers");

  if (!Number.isInteger(frames) || frames <= 0)
    throw new RangeError("frames must be a positive integer");

  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError("fps must be positive");

  const stage = document.getElementById("stage");

  if (!(stage instanceof HTMLCanvasElement)) throw new Error("Missing #stage canvas");
  stage.width = width;
  stage.height = height;
  const compositor = await GpuCompositor.create({ canvas: stage });

  if (compositor === undefined) throw new Error("WebGPU unavailable in Electron");
  let bitmap: ImageBitmap | undefined;
  let gpuTexture: GPUTexture | undefined;

  try {
    bitmap = await createSyntheticBitmap();
    gpuTexture = createProceduralTexture(compositor.device);

    const frameAt = createFrameBuilder(width, height, frames, bitmap, gpuTexture);

    const render = (index: number, includeGpuTexture: boolean): void => {
      if (!compositor.renderFrame(frameAt(index, includeGpuTexture)))
        throw new Error(`Preview render failed at frame ${index}`);
    };

    for (let index = 0; index < WARMUP_FRAMES; index++) {
      render(Math.min(frames - 1, Math.floor((index / WARMUP_FRAMES) * frames)), true);
    }

    await compositor.device.queue.onSubmittedWorkDone();
    const benchmarkStarted = performance.now();

    for (let index = 0; index < BENCHMARK_FRAMES; index++) {
      render(Math.floor((index / BENCHMARK_FRAMES) * frames), true);
    }

    await compositor.device.queue.onSubmittedWorkDone();
    const totalMs = performance.now() - benchmarkStarted;
    const avgRenderMs = totalMs / BENCHMARK_FRAMES;
    const midFrame = Math.floor(frames / 2);

    render(midFrame, true);
    const pixelCheck = samplePixelCheck(stage);
    const previewIntegration = await runPreviewIntegration(bitmap);

    const exported = await GpuVideoExporter.exportFrames({ width, height, fps }, frames, (index) =>
      frameAt(index, false),
    );

    return {
      adapter: compositor.adapterInfo,
      previewBench: { frames: BENCHMARK_FRAMES, totalMs, avgRenderMs },
      pixelCheck,
      previewIntegration,
      exportStats: exported.stats,
      mp4Base64: encodeBase64(exported.bytes),
    };
  } finally {
    gpuTexture?.destroy();
    bitmap?.close();
    compositor.dispose();
  }
}

function start(options?: RunOptions): void {
  runState = { state: "pending" };
  void run(options).then(
    (result) => {
      runState = { state: "done", value: JSON.stringify(result) };
    },
    (error) => {
      runState = {
        state: "error",
        error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      };
    },
  );
}

function poll(): string {
  return JSON.stringify(runState);
}

declare global {
  interface Window {
    cutfacWebGpuVerify: {
      run(options?: RunOptions): Promise<VerifyResult>;
      start(options?: RunOptions): void;
      poll(): string;
    };
  }
}

window.cutfacWebGpuVerify = { run, start, poll };
