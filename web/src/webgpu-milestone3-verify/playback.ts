import { LiveComposition } from "../../../src/core/composition.ts";
import { q, request } from "../api/client.ts";
import { itemApi } from "../api/items.ts";
import { CompositionPreview } from "../lib/composition-preview.ts";
import { onFramePainted, paintedFrame } from "../lib/frame-paint.ts";
import { acquireSharedGpuDevice } from "../lib/gpu/gpu-device.ts";
import { Player } from "../lib/player.ts";
import { expected, from, probeCount, probeSlot, until, type Playback } from "./playback-metrics.ts";

const rows = expected * 2;

const width = 1080;

const height = 720;

const stride = width + probeCount;

function barcode(data: Uint8ClampedArray, row: number) {
  const cell = (i: number) => data[(stride * row + 90 * i + 45) * 4] ?? 0;

  if (cell(10) < 190 || cell(11) > 30) return -1;
  let code = 0;

  for (let bit = 0; bit < 10; bit++) {
    const level = cell(bit);

    if (level > 190) code += 2 ** bit;
    else if (level > 30) return -1;
  }

  return code;
}

function features(data: Uint8ClampedArray, slot: number, index: number) {
  let modelHeight = 0;
  let modelY = 0;
  let springWidth = 0;
  let springX = 0;

  for (let y = 0; y < height; y++) {
    const i = 4 * (stride * y + width + slot);
    const blue = data[i + 2]!;

    if (blue > 100 && blue > data[i]! + 45 && blue > data[i + 1]! + 15) {
      modelHeight++;
      modelY += 240 + y;
    }
  }

  const row = (rows + slot * 2) * stride;

  for (let x = 0; x < width; x++) {
    const i = 4 * (row + x);

    if (data[i + 1]! > 120 && data[i + 1]! > data[i]! + 90) {
      springWidth++;
      springX += x;
    }
  }

  return {
    index,
    modelY: modelY / Math.max(1, modelHeight),
    modelHeight,
    springX: springX / Math.max(1, springWidth),
    springWidth,
    gray: data[4 * (row + stride + 540)]!,
    spill: data[4 * (row + stride + 438)]!,
  };
}

async function measure(
  canvas: HTMLCanvasElement,
  player: Player,
  signal: AbortSignal,
): Promise<Playback> {
  const ctx = new OffscreenCanvas(stride, height).getContext("2d");

  if (!ctx) throw new Error("Cannot capture canvas strips");
  const frames: Omit<Playback["paints"][number], "source">[] = [];
  const sampled = new Map<number, number>();
  const clock = new Set<number>();
  const target = () => Math.floor(player.getState().time * 60 + 1e-7);
  let warmupMs = -1;
  let start = -1;
  const stop = new AbortController();

  try {
    const end = await new Promise<number>((resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener("abort", () => reject(signal.reason), { signal: stop.signal });

      const unsubscribe = player.subscribe(() => {
        if (start < 0) return;
        const index = target();

        if (index < from) return;
        const at = performance.now() - start;

        if (warmupMs < 0) warmupMs = at;

        if (index >= until) resolve(at);
        else clock.add(index);
      });

      stop.signal.addEventListener("abort", unsubscribe);

      const unpaint = onFramePainted(player, () => {
        const shown = paintedFrame(player);

        if (!shown || shown.canvas !== canvas || shown.fps.num !== 60 || shown.fps.den !== 1) {
          reject(new Error("Unexpected playback paint"));

          return;
        }

        if (start < 0) {
          start = performance.now();
          queueMicrotask(() => player.play());

          return;
        }

        const { index } = shown;

        if (player.getState().paused || index < from || index >= until) return;
        const now = performance.now();
        const row = frames.length;

        if (row >= rows) {
          reject(new Error("Too many repeated paints"));

          return;
        }

        // Freeze one row per event and extra centerlines at key poses. No getImageData in the loop.
        ctx.drawImage(canvas, 0, 48, width, 1, 0, row, width, 1);
        const slot = probeSlot(index);

        if (slot >= 0 && !sampled.has(slot)) {
          sampled.set(slot, index);
          ctx.drawImage(canvas, 540, 240, 1, height, width + slot, 0, 1, height);
          ctx.drawImage(canvas, 0, 1140, width, 1, 0, rows + slot * 2, width, 1);
          ctx.drawImage(canvas, 0, 1380, width, 1, 0, rows + slot * 2 + 1, width, 1);
        }

        frames.push({
          index,
          target: target(),
          at: now - start,
          width: canvas.width,
          height: canvas.height,
          copyMs: performance.now() - now,
        });
      });

      stop.signal.addEventListener("abort", unpaint);
    });

    const read = performance.now();
    const { data } = ctx.getImageData(0, 0, stride, height);

    return {
      warmupMs,
      elapsedMs: end - warmupMs,
      readbackMs: performance.now() - read,
      clockFrames: clock.size,
      paints: frames.map((p, i) => ({ ...p, source: barcode(data, i) })),
      probes: Array.from(sampled, ([slot, index]) => features(data, slot, index)),
    };
  } finally {
    stop.abort();
  }
}

export async function playback(id: string) {
  const [item, doc, device] = await Promise.all([
    itemApi.item(id),
    request(LiveComposition, `/api/item/composition${q(id)}`),
    acquireSharedGpuDevice(),
  ]);

  const canvas = document.querySelector("canvas");

  if (!canvas || !device) throw new Error("No WebGPU stage");
  canvas.style.width = `${doc.film.width}px`;
  canvas.style.height = `${doc.film.height}px`;

  const player = new Player();
  const errors = new AbortController();

  const preview = new CompositionPreview(canvas, player, (failed) => {
    if (failed) errors.abort();
  });

  try {
    player.toggleMute();
    preview.update({ ...doc, id, dir: item.dir });
    const signal = AbortSignal.any([errors.signal, AbortSignal.timeout(20_000)]);

    return { adapter: device.adapterInfo, trace: await measure(canvas, player, signal) };
  } finally {
    preview.dispose();
  }
}
