import { sourceUrl, type LiveFilm } from "./composition-clip.ts";
import { buildCompositionGpuFrame, type CompositionPaintInput } from "./composition-gpu.ts";
import { CompositionScenes } from "./composition-scene3d.ts";
import { GpuCompositor } from "./gpu/gpu-compositor.ts";
import { acquireSharedGpuDevice } from "./gpu/gpu-device.ts";

const RELEASE_IDLE_MS = 1000;

const TEXTURE_BYTES = 16 * 1024 * 1024;

async function connect(signal: AbortSignal) {
  const handle = await acquireSharedGpuDevice();
  signal.throwIfAborted();

  if (!handle) return;
  const canvas = document.createElement("canvas");

  const compositor = await GpuCompositor.create({
    canvas,
    device: handle.device,
    adapterInfo: handle.adapterInfo,
    format: handle.preferredFormat,
    textureBudgetBytes: TEXTURE_BYTES,
    previewRole: "strip",
  });

  if (signal.aborted) {
    compositor?.dispose();
    signal.throwIfAborted();
  }

  if (compositor) return { canvas, compositor, scenes: new CompositionScenes("strip") };
}

let renderer: Awaited<ReturnType<typeof connect>>;

let releaseTimer: ReturnType<typeof setTimeout> | undefined;

let tail = Promise.resolve();

async function release() {
  const current = renderer;
  renderer = undefined;
  current?.compositor.dispose();
  await current?.scenes.dispose();
}

export function releaseStripGpu() {
  clearTimeout(releaseTimer);
  tail = tail.then(release).catch(() => undefined);

  return tail;
}

async function render(
  doc: LiveFilm,
  input: CompositionPaintInput,
  quality: number,
  signal: AbortSignal,
  stopped: Promise<never>,
) {
  signal.throwIfAborted();

  if (renderer?.compositor.isLost) await release();
  signal.throwIfAborted();
  renderer ??= await Promise.race([connect(signal), stopped]);
  signal.throwIfAborted();

  if (!renderer) return;
  const { canvas, compositor, scenes } = renderer;

  const textures = await scenes.render(
    compositor.device,
    input.scene,
    input.frame,
    doc.film.fps,
    (src) => sourceUrl(doc, src),
    signal,
    Math.min(input.pixelWidth / input.width, input.pixelHeight / input.height),
  );

  signal.throwIfAborted();
  const spec = buildCompositionGpuFrame({ ...input, textures });

  if (compositor.renderFrame(spec, input.pixelWidth, input.pixelHeight))
    return canvas.toDataURL("image/jpeg", quality);

  if (compositor.pressure) throw compositor.pressure;
}

// Target changes may start another slot before the old 3D render finishes aborting.
export async function paintGpuSlot(
  doc: LiveFilm,
  input: CompositionPaintInput,
  quality: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  clearTimeout(releaseTimer);
  const stopped = Promise.withResolvers<never>();
  const abort = () => stopped.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  const result = tail.then(() => render(doc, input, quality, signal, stopped.promise));

  const idle = () => {
    if (tail !== pending) return;
    releaseTimer = setTimeout(releaseStripGpu, RELEASE_IDLE_MS);
  };

  const pending = result.then(idle, idle);
  tail = pending;

  try {
    return await Promise.race([result, stopped.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
