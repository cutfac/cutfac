import { GpuScene3DRenderer } from "../lib/gpu/gpu-scene3d.ts";
import {
  buildMinimalTestGlb,
  GpuCompositor,
  GpuVideoExporter,
  type Gpu3DSceneSpec,
  type Gpu3DGlbObject,
  type GpuColor,
  type GpuFrameSpec,
  type GpuRectLayer,
} from "../lib/gpu/index.ts";

const SAMPLE_WIDTH = 240,
  SAMPLE_HEIGHT = 135,
  PIXELS = SAMPLE_WIDTH * SAMPLE_HEIGHT,
  WARMUP_FRAMES = 5,
  BENCHMARK_FRAMES = 30,
  FADE_FRAMES = 4,
  BASE64_CHUNK = 32 * 1024;

interface RunOptions {
  readonly width?: number;
  readonly height?: number;
  readonly frames?: number;
  readonly fps?: number;
}

function buildSceneSpec(
  index: number,
  totalFrames: number,
  fps: number,
  width: number,
  height: number,
  glbBytes: Uint8Array,
  clipTime: number | undefined,
): Gpu3DSceneSpec {
  const t = index / fps;

  const hero: Gpu3DGlbObject = {
    kind: "glb",
    id: "glb-hero",
    data: glbBytes,
    clipName: "spin_bob",
    clipLoop: true,
    normalizeHeight: 1.5,
    position: [-0.85, 0, 0],
    castShadow: true,
    receiveShadow: true,
  };

  return {
    width,
    height,
    background: "transparent",
    environment: "studio",
    toneMappingExposure: 1.1,
    camera: {
      fov: 42,
      position: [0, 2, 5],
      target: [0, 0.75, 0],
      orbit: {
        target: [0, 0.75, 0],
        radius: 4.8,
        azimuthDeg: 25 + (index / Math.max(1, totalFrames)) * 120,
        elevationDeg: 22,
      },
    },
    lights: [
      { kind: "ambient", color: "#dbeafe", intensity: 0.35 },
      { kind: "hemisphere", skyColor: "#e0f2fe", groundColor: "#1e293b", intensity: 0.55 },
      {
        kind: "directional",
        color: "#fff7ed",
        intensity: 2.6,
        position: [4, 7, 5],
        target: [0, 0.5, 0],
        castShadow: true,
        shadowMapSize: 1024,
        shadowBounds: 5,
      },
      {
        kind: "point",
        color: "#38bdf8",
        intensity: 1.8,
        position: [-3.5, 2.5, -2],
        distance: 14,
        decay: 2,
      },
    ],
    objects: [
      clipTime === undefined ? hero : { ...hero, clipTime },
      {
        kind: "primitive",
        id: "metal-sphere",
        // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- scene3d primitive contract
        shape: "sphere",
        size: [1.1, 1.1, 1.1],
        position: [1.05, 0.55, 0.2],
        material: { color: "#f59e0b", metalness: 0.75, roughness: 0.22 },
        castShadow: true,
        receiveShadow: true,
      },
      {
        kind: "primitive",
        id: "accent-torus",
        // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- scene3d primitive contract
        shape: "torus",
        size: [0.95, 0.95, 0.95],
        position: [0.1, 1.65, -0.5],
        rotation: [0.4 + t * 0.8, t * 1.4, 0],
        material: { color: "#f43f5e", metalness: 0.35, roughness: 0.3 },
        castShadow: true,
        receiveShadow: true,
      },
      {
        kind: "primitive",
        id: "ground-pedestal",
        // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- scene3d primitive contract
        shape: "cylinder",
        size: [4.2, 0.2, 4.2],
        position: [0, -0.1, 0],
        material: { color: "#334155", metalness: 0.15, roughness: 0.75 },
        receiveShadow: true,
      },
    ],
  };
}

function buildFrameSpec(
  index: number,
  totalFrames: number,
  width: number,
  height: number,
  sceneTexture: GPUTexture,
  backgroundOverride?: GpuColor,
): GpuFrameSpec {
  const phase = (index / totalFrames) * 2 * Math.PI;
  const background: GpuColor = backgroundOverride ?? [0.05, 0.08, 0.16, 1];
  const transform = { x: 0, y: 0, width, height };
  const backdrop: GpuRectLayer = { kind: "rect", transform, fill: background };

  const badge: GpuRectLayer = {
    kind: "rect",
    transform: {
      x: width * (0.045 + 0.01 * Math.sin(phase)),
      y: height * 0.06,
      width: width * 0.16,
      height: height * 0.08,
      opacity: 0.9 + 0.1 * Math.cos(phase),
    },
    fill: [0.15, 0.8, 1, 1],
    gradient: { startColor: [0.15, 0.8, 1, 1], endColor: [0.48, 0.32, 1, 1], angleRad: 0.2 },
    cornerRadius: height * 0.04,
    border: { width: height * 0.003, color: [1, 1, 1, 0.8] },
    shadow: { offsetX: 0, offsetY: height * 0.008, blur: height * 0.012, color: [0, 0, 0, 0.5] },
  };

  const scene = { kind: "texture", texture: sceneTexture, transform, fit: "stretch" } as const;

  if (backgroundOverride) return { width, height, background, layers: [backdrop, scene, badge] };

  const ramp = Math.min(FADE_FRAMES, Math.ceil(totalFrames / 2));
  const fade = Math.min(1, (index + 1) / ramp, (totalFrames - index) / ramp);

  return {
    width,
    height,
    background,
    layers: [
      {
        ...backdrop,
        gradient: { startColor: background, endColor: [0.23, 0.35, 0.52, 1], angleRad: 0.9 },
      },
      scene,
      badge,
    ],
    postFx: {
      grade: { exposure: 0.04, contrast: 1.06, saturation: 1.08, vignette: 0.16 },
      fade,
    },
  };
}

function sample(stage: HTMLCanvasElement) {
  const canvas = new OffscreenCanvas(SAMPLE_WIDTH, SAMPLE_HEIGHT);
  const context = canvas.getContext("2d");

  if (!context) throw new Error("2D sampling context unavailable");
  context.drawImage(stage, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);

  return context.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT).data;
}

function rgbaAt(data: Uint8ClampedArray, x: number, y: number): GpuColor {
  const offset = (Math.floor(y * SAMPLE_HEIGHT) * SAMPLE_WIDTH + Math.floor(x * SAMPLE_WIDTH)) * 4;

  return [data[offset] ?? 0, data[offset + 1] ?? 0, data[offset + 2] ?? 0, data[offset + 3] ?? 0];
}

function checkPixels(data: Uint8ClampedArray) {
  let nonBlack = 0;
  let lumaSum = 0;
  let lumaSquareSum = 0;

  for (let offset = 0; offset < data.length; offset += 4) {
    const red = data[offset] ?? 0;
    const green = data[offset + 1] ?? 0;
    const blue = data[offset + 2] ?? 0;
    const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;

    if (red > 12 || green > 12 || blue > 12) nonBlack++;
    lumaSum += luma;
    lumaSquareSum += luma * luma;
  }

  const nonBlackRatio = nonBlack / PIXELS;
  const lumaStdDev = Math.sqrt(Math.max(0, lumaSquareSum / PIXELS - (lumaSum / PIXELS) ** 2));

  return {
    centerRgba: rgbaAt(data, 0.5, 0.5),
    cornerRgba: rgbaAt(data, 0.92, 0.92),
    badgeRgba: rgbaAt(data, 0.125, 0.1),
    nonBlackRatio,
    lumaStdDev,
    passed: nonBlackRatio > 0.5 && lumaStdDev > 10,
  };
}

function rgbDiff(a: Uint8ClampedArray, b: Uint8ClampedArray, offset: number) {
  return Math.max(
    Math.abs((a[offset] ?? 0) - (b[offset] ?? 0)),
    Math.abs((a[offset + 1] ?? 0) - (b[offset + 1] ?? 0)),
    Math.abs((a[offset + 2] ?? 0) - (b[offset + 2] ?? 0)),
  );
}

function checkAlpha(red: Uint8ClampedArray, blue: Uint8ClampedArray) {
  const a = rgbaAt(red, 0.92, 0.92);
  const b = rgbaAt(blue, 0.92, 0.92);
  const cornerShowsBackground = a[0] > 180 && a[2] < 60 && b[2] > 180 && b[0] < 60;
  let invariant = 0;
  let count = 0;

  for (let i = 0; i < PIXELS; i++) {
    if (i % SAMPLE_WIDTH < SAMPLE_WIDTH * 0.25 && i < PIXELS * 0.2) continue;
    count++;

    if (rgbDiff(red, blue, i * 4) <= 6) invariant++;
  }

  const opaque3dRatio = invariant / count;

  return {
    cornerShowsBackground,
    opaque3dRatio,
    passed: cornerShowsBackground && opaque3dRatio > 0.08,
  };
}

async function checkAnimation(
  sampleClip: (time: number | undefined) => Promise<Uint8ClampedArray>,
) {
  const restBefore = await sampleClip(undefined);
  const a = await sampleClip(0);
  const b = await sampleClip(0.5);
  const restAfter = await sampleClip(undefined);
  const c = await sampleClip(0);
  let changedPixels = 0;
  let determinismMaxDiff = 0;

  for (let offset = 0; offset < a.length; offset += 4) {
    if (rgbDiff(a, b, offset) > 8) changedPixels++;
    determinismMaxDiff = Math.max(
      determinismMaxDiff,
      rgbDiff(a, c, offset),
      rgbDiff(restBefore, restAfter, offset),
    );
  }

  return {
    changedPixels,
    determinismMaxDiff,
    passed: changedPixels > 20 && determinismMaxDiff === 0,
  };
}

async function preview(
  stage: HTMLCanvasElement,
  frames: number,
  fps: number,
  sceneAt: (index: number, clipTime: number | undefined) => Gpu3DSceneSpec,
) {
  const compositor = await GpuCompositor.create({ canvas: stage });

  if (!compositor) throw new Error("WebGPU unavailable in Electron");
  const scene3d = new GpuScene3DRenderer();
  const { width, height } = stage;

  const render = (index: number, clipTime: number | undefined) =>
    scene3d.renderToTexture(sceneAt(index, clipTime), compositor.device);

  const composite = (index: number, texture: GPUTexture, background?: GpuColor) => {
    if (!compositor.renderFrame(buildFrameSpec(index, frames, width, height, texture, background)))
      throw new Error(`Preview render failed at frame ${index}`);
  };

  try {
    const benchmark = async (count: number) => {
      let sceneMs = 0;
      let compositeMs = 0;

      for (let i = 0; i < count; i++) {
        const index = Math.floor((i / count) * frames);
        const started = performance.now();
        const texture = await render(index, index / fps);

        await compositor.device.queue.onSubmittedWorkDone();
        const split = performance.now();

        composite(index, texture);
        await compositor.device.queue.onSubmittedWorkDone();
        sceneMs += split - started;
        compositeMs += performance.now() - split;
      }

      const totalMs = sceneMs + compositeMs;

      return {
        frames: count,
        totalMs,
        avgTotalMs: totalMs / count,
        avg3dMs: sceneMs / count,
        avgCompositeMs: compositeMs / count,
      };
    };

    await benchmark(WARMUP_FRAMES);
    const previewBench = await benchmark(BENCHMARK_FRAMES);
    const mid = Math.floor(frames / 2);
    const texture = await render(mid, mid / fps);

    composite(mid, texture);
    const pixelCheck = checkPixels(sample(stage));

    composite(mid, texture, [0.85, 0.1, 0.1, 1]);
    const red = sample(stage);

    composite(mid, texture, [0.1, 0.2, 0.85, 1]);
    const alphaCheck = checkAlpha(red, sample(stage));

    const animationCheck = await checkAnimation(async (clipTime) => {
      composite(15, await render(15, clipTime), [0.05, 0.08, 0.16, 1]);

      return sample(stage);
    });

    return {
      adapter: compositor.adapterInfo,
      previewBench,
      pixelCheck,
      alphaCheck,
      animationCheck,
    };
  } finally {
    try {
      await scene3d.dispose();
    } finally {
      compositor.dispose();
    }
  }
}

function encodeBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];

  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK)));
  }

  return btoa(chunks.join(""));
}

export async function run({ width = 1920, height = 1080, frames = 60, fps = 30 }: RunOptions = {}) {
  if (![width, height, frames].every((value) => Number.isInteger(value) && value > 0))
    throw new RangeError("width, height and frames must be positive integers");

  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError("fps must be positive");

  const stage = document.getElementById("stage");

  if (!(stage instanceof HTMLCanvasElement)) throw new Error("Missing #stage canvas");
  stage.width = width;
  stage.height = height;
  const glbBytes = buildMinimalTestGlb("#38bdf8");

  const sceneAt = (index: number, clipTime: number | undefined) =>
    buildSceneSpec(index, frames, fps, width, height, glbBytes, clipTime);

  const checks = await preview(stage, frames, fps, sceneAt);
  const exporter = await GpuVideoExporter.create({ width, height, fps });
  const exportScene3d = new GpuScene3DRenderer();

  try {
    for (let index = 0; index < frames; index++) {
      const tex = await exportScene3d.renderToTexture(sceneAt(index, index / fps), exporter.device);

      await exporter.encodeFrame(buildFrameSpec(index, frames, width, height, tex));
    }

    const exported = await exporter.finish();

    return { ...checks, exportStats: exported.stats, mp4Base64: encodeBase64(exported.bytes) };
  } finally {
    try {
      await exportScene3d.dispose();
    } finally {
      exporter.dispose();
    }
  }
}

type RunState =
  | { readonly state: "pending" }
  | { readonly state: "done"; readonly value: string }
  | { readonly state: "error"; readonly error: string };

let runState: RunState = { state: "pending" };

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
    cutfacWebGpuScene3dVerify: { run: typeof run; start: typeof start; poll: typeof poll };
  }
}

window.cutfacWebGpuScene3dVerify = { run, start, poll };
