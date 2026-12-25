import { defineVideo } from "../../../src/core/composition.ts";
import { fileUrl, playbackUrl } from "../api/client.ts";
import { itemApi, type ItemDetail } from "../api/items.ts";
import { CompositionPreview, type LiveFilm } from "../lib/composition-preview.ts";
import { acquireSharedGpuDevice } from "../lib/gpu/gpu-device.ts";
import { Player } from "../lib/player.ts";
import { VideoPackets } from "../lib/video-packets.ts";
import { bounded } from "./edit-stage.ts";
import { instrument } from "./probe.ts";

const cases = [
  { file: "matrix-turn.mov", mode: "turn", width: 160, height: 320, startMs: 0 },
  { file: "matrix-delay.webm", mode: "delay", width: 240, height: 160, startMs: 250 },
  { file: "matrix-native.webm", mode: "native", width: 240, height: 160, startMs: 0 },
] as const;

type Source = (typeof cases)[number];

const colors = {
  red: [255, 0, 0],
  lime: [0, 255, 0],
  blue: [0, 0, 255],
  yellow: [255, 255, 0],
  white: [255, 255, 255],
  black: [0, 0, 0],
};

function chart(image: VideoFrame | HTMLVideoElement | HTMLCanvasElement, turned: boolean) {
  const ctx = new OffscreenCanvas(16, 16).getContext("2d", { willReadFrequently: true });

  if (!ctx) throw new Error("No matrix readback surface");
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(image, 0, 0, 16, 16);
  const { data } = ctx.getImageData(0, 0, 16, 16);

  const matches = (x: number, y: number, color: keyof typeof colors) =>
    colors[color].every((v, c) => Math.abs(data[(y * 16 + x) * 4 + c]! - v) < 60);

  // FFmpeg's −90° display matrix is a clockwise turn in canvas coordinates.
  const corners = turned
    ? (["blue", "red", "yellow", "lime"] as const)
    : (["red", "lime", "blue", "yellow"] as const);

  for (const [i, color] of corners.entries()) {
    if (!matches(i % 2 ? 12 : 4, i < 2 ? 4 : 12, color))
      throw new Error(`display quadrant ${i} is not ${color}`);
  }

  let ordinal = 0;

  for (let bit = 0; bit < 4; bit++) {
    const center = 2 + bit * 4;
    const x = turned ? 8 : center;
    const y = turned ? center : 8;

    if (matches(x, y, "white")) ordinal |= 1 << bit;
    else if (!matches(x, y, "black")) throw new Error(`unreadable stamp cell ${bit}`);
  }

  return ordinal;
}

async function reads(packets: VideoPackets, source: Source, signal: AbortSignal) {
  const { width, height, startMs, mode } = source;
  const observed = [];

  for (const [ms, ordinal] of [
    [0, 0],
    [880, 8],
    [125, 1],
    [1100, 11],
    [599, 5],
  ] as const) {
    const at = (startMs + ms) / 1000;
    const frame = await packets.read(at, signal);

    if (!frame) throw new Error(`read(${at}) returned no frame`);

    try {
      if (frame.displayWidth !== width || frame.displayHeight !== height)
        throw new Error(
          `display ${frame.displayWidth}×${frame.displayHeight}, expected ${width}×${height}`,
        );
      const seen = chart(frame, mode === "turn");
      const pts = (startMs + 100 * ordinal) * 1000;

      if (frame.timestamp !== pts || seen !== ordinal)
        throw new Error(
          `read(${at}) got ${seen}@${frame.timestamp}µs, expected ${ordinal}@${pts}µs`,
        );
      observed.push(`${seen}@${frame.timestamp / 1000}`);
    } finally {
      frame.close();
    }
  }

  return `WebCodecs ${width}×${height}, oriented colors, ordinal@PTS(ms) ${observed.join(", ")}`;
}

async function nativePlayback(url: string, source: Source) {
  const video = document.createElement("video");
  const listeners = new AbortController();
  const { signal } = listeners;
  video.muted = true;
  video.playsInline = true;

  if (!url.startsWith("/")) video.crossOrigin = "anonymous";
  video.src = url;

  const progress = new Promise<void>((resolve, reject) => {
    video.addEventListener(
      "error",
      () => reject(new Error(`native media error ${video.error?.code}`)),
      { signal },
    );
    video.addEventListener(
      "timeupdate",
      () => {
        if (video.currentTime >= 0.5 && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
          resolve();
      },
      { signal },
    );
  });

  try {
    await bounded(Promise.all([video.play(), progress]), "native playback", 6000);
    const seen = chart(video, source.mode === "turn");

    if (!seen || seen > 11) throw new Error(`native picture did not advance (stamp ${seen})`);

    return `native ${video.videoWidth}×${video.videoHeight} played to ${video.currentTime.toFixed(2)}s, visible stamp ${seen} (not exact)`;
  } finally {
    listeners.abort();
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
}

async function nativePreview(item: ItemDetail, file: string, errors: string[]) {
  const asset = item.media.find((m) => m.name === file);

  if (!asset) throw new Error("Missing VP8 media entry");

  const doc: LiveFilm = {
    id: item.id,
    dir: item.dir,
    revision: `matrix-${asset.mtime}`,
    assets: { [file]: String(asset.mtime) },
    changes: [],
    published: false,
    film: defineVideo({
      version: 1,
      output: "matrix.mp4",
      width: 240,
      height: 160,
      fps: { num: 10, den: 1 },
      scenes: [
        {
          id: "vp8",
          frames: 12,
          background: "#000000",
          video: { src: file },
          grade: { saturation: 1 },
          layers: [],
        },
      ],
    }),
  };

  const handle = await acquireSharedGpuDevice();

  if (!handle) throw new Error("VP8 preview GPU unavailable");
  const player = new Player();
  player.restore(0, true);
  const canvas = document.createElement("canvas");
  canvas.style.width = "240px";
  canvas.style.height = "160px";
  const probe = instrument(handle.device, { lines: [], errors, captures: [] });
  let preview: CompositionPreview | undefined;

  try {
    document.body.append(canvas);
    preview = new CompositionPreview(canvas, player, (failed, reason) => {
      if (failed) errors.push(`${file} preview: ${reason ?? "failed"}`);
    });
    const stamps: number[] = [];

    // Observe actual GPU presentations, including native draws without exact-frame receipts.
    for (const target of [0, 4, 9]) {
      const next = Promise.withResolvers<number>();

      const off = probe.observe(doc, (index, path) => {
        if (path === "native" && index >= target && (target === 0 || !player.getState().paused))
          next.resolve(index);
      });

      try {
        if (target === 0) preview.update(doc);
        else if (target === 4) player.play();
        const index = await bounded(next.promise, `VP8 GPU presentation at ${target}`, 6000);
        const seen = chart(canvas, false);

        if (
          (target === 0 && seen !== 0) ||
          seen > 11 ||
          seen <= (stamps.at(-1) ?? -1) ||
          Math.abs(seen - index) > 2
        )
          throw new Error(`VP8 preview stamp ${seen} at ${index}, prior ${stamps.join(",")}`);
        stamps.push(seen);
      } finally {
        off();
      }
    }

    await bounded(handle.device.queue.onSubmittedWorkDone(), "VP8 preview GPU drain", 2500);

    return `muted Player + CompositionPreview, native WebGPU stamps ${stamps.join("→")} (not exact)`;
  } finally {
    try {
      preview?.dispose();
    } finally {
      probe.dispose();
      canvas.remove();
      canvas.width = 0;
    }
  }
}

export async function measureMatrix(id: string): Promise<{ lines: string[]; errors: string[] }> {
  const item = await itemApi.item(id, AbortSignal.timeout(10_000));
  const lines: string[] = [];
  const errors: string[] = [];

  for (const source of cases) {
    const { file, mode } = source;
    const version = item.media.find((m) => m.name === file)?.mtime;
    const url = playbackUrl(fileUrl(`${item.dir}/${file}`, version));
    const packets = new VideoPackets(url);
    const controller = new AbortController();
    let admitted = false;

    try {
      admitted = await bounded(packets.open(), "VideoPackets.open", 6000);

      if (mode === "native") {
        if (admitted || packets.rejection !== "unsupported")
          throw new Error(`expected unsupported, got ${admitted ? "admitted" : "failed"}`);
        lines.push(`${file}: VP8 declined by VideoPackets as unsupported`);
      } else {
        if (!admitted) throw new Error(`open declined (${packets.rejection ?? "failed"})`);
        const work = reads(packets, source, controller.signal);
        lines.push(`${file}: ${await bounded(work, "packet reads", 6000)}`);
      }
    } catch (error) {
      errors.push(`${file} VideoPackets: ${error instanceof Error ? error.message : "failed"}`);
    } finally {
      controller.abort();
      packets.dispose();
    }

    if (mode !== "native" && admitted) continue;

    try {
      const result =
        mode === "native" ? nativePreview(item, file, errors) : nativePlayback(url, source);

      lines.push(`${file}: ${await result}`);
    } catch (error) {
      errors.push(`${file} native: ${error instanceof Error ? error.message : "failed"}`);
    }
  }

  return { lines, errors };
}
