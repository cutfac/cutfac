import { Console, Effect } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { encodePart } from "../src/core/compositionEncode.ts";
import { probeSource } from "../src/core/compositionSource.ts";
import { fileKey } from "../src/core/fileName.ts";
import { ffmpeg } from "../src/core/media.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure } from "./render-parity-error.ts";
import { generateMedia } from "./render-parity-media.ts";
import { decodeBarcode, imageStats } from "./render-parity-metrics.ts";
import { DEFAULT_PSNR_FLOOR } from "./render-parity-report.ts";
import { film } from "./webgpu-milestone3-fixture.ts";
import type { FrameAt } from "./webgpu-milestone3-pixels.ts";

const charts = [
  { id: "HLG", src: "barhlg.mp4", transfer: "arib-std-b67", from: 0, frames: 18, offset: 5 },
  { id: "PQ", src: "barpq.mp4", transfer: "smpte2084", from: 18, frames: 21, offset: 27 },
  { id: "BT601", src: "bar601.mp4", transfer: "smpte170m", from: 39, frames: 33, offset: 47 },
] as const;

const referenceFile = (id: string) => `.check/cpu-${fileKey(id)}.rgb`;

export const colorFilm = Effect.fn("milestone3.colorFilm")(function* (dir: string) {
  const ws = yield* Workspace;
  yield* ws.safeDirectory(".check");

  for (const { id, src, transfer, offset } of charts) {
    const input = yield* ws.abs(`${dir}/${src}`);
    yield* generateMedia(input, src);
    const digest = yield* ws.digest(`${dir}/${src}`);
    const { video, start, end, hasAudio } = yield* probeSource(input, digest);
    const matrix = id === "BT601" ? "smpte170m" : "bt2020nc";
    yield* Console.log(
      `${id} ffprobe: input matrix=${video?.color_space}, transfer=${video?.color_transfer}, range=${video?.color_range}`,
    );

    if (
      video?.color_transfer !== transfer ||
      video.color_range !== "tv" ||
      video.color_space !== matrix ||
      video.color_primaries !== (id === "BT601" ? "smpte170m" : "bt2020") ||
      (id !== "BT601" && video.pix_fmt !== "yuv420p10le")
    )
      return yield* failure(`${id}: unexpected source color metadata`);

    // Only the barcode changes; one source-only CPU cut covers the static bar interiors.
    const scene = { id, frames: 1, video: { src, offset }, background: "#000000", layers: [] };
    const source = { path: input, digest, audio: hasAudio, duration: end, start };
    const cut = ".check/reference.mp4";
    yield* encodePart(
      { ...film, scenes: [scene] },
      { from: 0, until: 1, shot: { from: 0, until: 1, scene } },
      new Map([[src, source]]),
      ".check",
      cut,
    );
    yield* ffmpeg([
      "-i",
      yield* ws.regularFile(cut),
      "-vf",
      "scale=flags=full_chroma_int+accurate_rnd,format=rgb24",
      "-f",
      "rawvideo",
      yield* ws.abs(referenceFile(id)),
    ]);
  }

  return defineVideo({
    ...film,
    scenes: charts.map(({ id, frames, src, offset }) => ({
      id,
      frames,
      video: { src, offset },
      background: "#000000",
      grade: { saturation: 1 },
      layers: [
        {
          id: "panel",
          kind: "box",
          x: 270,
          y: 876,
          width: 180,
          height: 64,
          color: "#19213e",
          radius: 18,
          border: { width: 5, color: "#ffffff" },
        },
      ],
    })),
  });
});

const { width, height } = film;

// Sample the interiors of the seven SMPTE bars, away from 4:2:0 chroma edges.
function swatches(rgb: Uint8Array) {
  const pixel = (x: number, y: number) => {
    const start = (y * width + x) * 3;

    return [...rgb.subarray(start, start + 3)];
  };

  const bars = [96, 154, 212, 270, 328, 386, 444].flatMap((x) => pixel(x, 300));
  const panel = pixel(270, 876);

  return { bars, panel, border: pixel(270, 846) };
}

const barError = (a: readonly number[], b: readonly number[]) =>
  Math.max(...a.map((value, i) => Math.abs(value - (b[i] ?? 0))));

export const checkColors = Effect.fn("milestone3.checkColors")(function* (
  label: string,
  frames: readonly number[],
  preview: FrameAt,
  decoded: FrameAt,
) {
  const ws = yield* Workspace;

  for (const { id, from, offset, frames: count } of charts) {
    const reference = yield* ws.peekBytes(
      yield* ws.regularFile(referenceFile(id)),
      width * height * 3 + 1,
    );

    if (
      reference.length !== width * height * 3 ||
      decodeBarcode(reference, width, height) !== offset
    )
      return yield* failure(`${id}: invalid CPU reference frame`);
    const cpu = swatches(reference).bars;
    const selected = frames.filter((n) => n >= from && n < from + count);
    const stats = [];

    for (const n of selected) {
      const a = preview(n);
      const b = decoded(n);
      const expected = offset + n - from;
      const left = swatches(a);
      const right = swatches(b);

      const error = barError(left.bars, right.bars);
      const cpuError = Math.max(barError(cpu, left.bars), barError(cpu, right.bars));

      const row = imageStats(a, b, width, height);
      stats.push({ ...row, error, cpuError });

      for (const rgb of [a, b]) {
        const code = decodeBarcode(rgb, width, height);

        if (code !== expected)
          return yield* failure(`${label} ${id} frame ${n}: source ${code}, expected ${expected}`);
      }

      for (const { bars, panel, border } of [left, right]) {
        const colored = [5, 3, 6].every(
          (bar, i) => (bars[bar * 3 + i] ?? 0) > (bars[bar * 3 + ((i + 1) % 3)] ?? 0) + 60,
        );

        const filled = [25, 33, 62].every((value, i) => Math.abs(value - (panel[i] ?? 0)) <= 10);

        if (!colored || !filled || Math.min(...border) < 190)
          return yield* failure(`${label} ${id} frame ${n}: missing color bars or styled panel`);
      }
    }

    yield* Console.log(
      `${label} ${id} frames ${selected.join(",")}: min PSNR ${Math.min(...stats.map((s) => s.psnr)).toFixed(2)} dB, min SSIM ${Math.min(...stats.map((s) => s.ssim)).toFixed(4)}, worst MAD ${Math.max(...stats.map((s) => s.mad)).toFixed(2)}, p99 ${Math.max(...stats.map((s) => s.p99))}, max bar channel error ${Math.max(...stats.map((s) => s.error))}, vs CPU ${Math.max(...stats.map((s) => s.cpuError))}`,
    );

    if (
      stats.length < 2 ||
      stats.some(
        (s) =>
          !(
            s.psnr >= DEFAULT_PSNR_FLOOR &&
            s.ssim >= 0.97 &&
            s.mad < 5 &&
            s.p99 < 35 &&
            s.error <= 8 &&
            s.cpuError <= 8
          ),
      )
    )
      return yield* failure(`${label} ${id}: color parity failed`);
  }
});
