import { LiveComposition, secondsAt, type FrameRate } from "../../../src/core/composition.ts";
import { q, request } from "../api/client.ts";
import { itemApi } from "../api/items.ts";
import { sourceUrl } from "../lib/composition-clip.ts";
import { exportCompositionGpu } from "../lib/composition-gpu-export.ts";
import { CompositionPreview } from "../lib/composition-preview.ts";
import { onFramePainted, paintedFrame } from "../lib/frame-paint.ts";
import { acquireSharedGpuDevice } from "../lib/gpu/gpu-device.ts";
import { Player } from "../lib/player.ts";
import { playback } from "./playback.ts";

function seek(player: Player, fps: FrameRate, index: number, signal: AbortSignal) {
  const start = performance.now();
  signal.throwIfAborted();

  return new Promise<{ png: string; ms: number }>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      unsubscribe();
    };

    const fail = () => {
      stop();
      reject(new Error(`Preview frame ${index} failed`));
    };

    const timer = window.setTimeout(fail, 12_000);

    const unsubscribe = onFramePainted(player, () => {
      const shown = paintedFrame(player);

      if (shown?.index !== index) return;
      stop();
      resolve({ ms: performance.now() - start, png: shown.canvas.toDataURL() });
    });

    signal.addEventListener("abort", fail);
    player.seek(secondsAt(fps, index));
  });
}

async function capture(id: string, frames: readonly number[]) {
  const doc = await request(LiveComposition, `/api/item/composition${q(id)}`);
  const item = await itemApi.item(id);
  const canvas = document.querySelector("canvas");

  if (!canvas) throw new Error("No stage");
  canvas.style.width = `${doc.film.width}px`;
  canvas.style.height = `${doc.film.height}px`;

  const player = new Player();
  const errors = new AbortController();

  const preview = new CompositionPreview(canvas, player, (failed) => {
    if (failed) errors.abort();
  });

  try {
    preview.update({ ...doc, id, dir: item.dir });
    const results = [];

    for (const index of frames)
      results.push(await seek(player, doc.film.fps, index, errors.signal));

    return results;
  } finally {
    preview.dispose();
  }
}

// The desktop API returns the published file, not encoder timings. This separate, short
// in-page measurement is never used as the reference or as either of the two deliverables.
async function bench(id: string) {
  const [item, doc, device] = await Promise.all([
    itemApi.item(id),
    request(LiveComposition, `/api/item/composition${q(id)}`),
    acquireSharedGpuDevice(),
  ]);

  if (!device) throw new Error("No preview WebGPU device");
  const live = { ...doc, id, dir: item.dir };
  const start = performance.now();

  const { stats } = await exportCompositionGpu({
    film: doc.film,
    range: { from: 10, until: 26 },
    sourceUrl: (src) => sourceUrl(live, src),
    captionUrl(caption) {
      const scene = doc.film.scenes.find((shot) => shot.layers.includes(caption));

      if (!scene) throw new Error("Unbound caption");

      const query = new URLSearchParams({
        id,
        scene: scene.id,
        layer: caption.id,
        revision: doc.revision,
      });

      return `/api/item/caption?${query}`;
    },
  });

  const elapsedMs = performance.now() - start;

  return {
    elapsedMs,
    preview: device.adapterInfo,
    stats,
  };
}

declare global {
  interface Window {
    cutfacMilestone3Bench: typeof bench;
    cutfacMilestone3Capture: typeof capture;
    cutfacMilestone3Playback: typeof playback;
  }
}

window.cutfacMilestone3Bench = bench;

window.cutfacMilestone3Capture = capture;

window.cutfacMilestone3Playback = playback;
