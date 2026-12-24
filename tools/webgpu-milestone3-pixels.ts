import { Console, Effect } from "effect";

import { failure } from "./render-parity-error.ts";
import { decodeBarcode, imageStats, meanAbsDiff } from "./render-parity-metrics.ts";
import { film, samples } from "./webgpu-milestone3-fixture.ts";

const { width, height } = film;

export const frameSize = width * height * 3;

type Region = readonly [left: number, top: number, width: number, height: number];

export type FrameAt = (frame: number) => Uint8Array;

const regions = {
  source: [0, 0, width, 120],
  cube: [15, 160, 240, 240],
  ring: [285, 160, 240, 240],
  spring: [0, 430, width, 180],
  badge: [170, 632, 200, 120],
  title: [100, 790, 340, 100],
  mono: [90, 160, 360, 360],
  swatch: [100, 590, 340, 200],
} satisfies Record<string, Region>;

function crop(rgb: Uint8Array, [x, y, w, h]: Region) {
  const out = new Uint8Array(w * h * 3);

  for (let row = 0; row < h; row++) {
    const start = ((row + y) * width + x) * 3;
    out.set(rgb.subarray(start, start + w * 3), row * w * 3);
  }

  return out;
}

function mask(
  rgb: Uint8Array,
  [left, top, w, h]: Region,
  match: (r: number, g: number, b: number) => boolean,
) {
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  let sumBlue = 0;
  let minX = width;
  let maxX = 0;

  for (let y = top; y < top + h; y++) {
    for (let x = left; x < left + w; x++) {
      const i = (y * width + x) * 3;
      const blue = rgb[i + 2] ?? 0;

      if (!match(rgb[i] ?? 0, rgb[i + 1] ?? 0, blue)) continue;
      count++;
      sumX += x;
      sumY += y;
      sumBlue += blue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
    }
  }

  return {
    count,
    x: sumX / count,
    y: sumY / count,
    blue: sumBlue / count,
    span: count > 0 ? maxX - minX + 1 : 0,
  };
}

const blue = (r: number, g: number, b: number) => b > 115 && b > r + 55 && b > g + 20;

const red = (r: number, g: number, b: number) => r > 100 && r > g + 50 && r > b + 40;

const green = (r: number, g: number) => g > 155 && g > r + 100;

const white = (r: number, g: number, b: number) => Math.min(r, g, b) > 190;

const bright = (r: number) => r > 75;

const meanBlue = (rgb: Uint8Array, area: Region) => mask(rgb, area, () => true).blue;

// These oracles don't consult the compositor, its animation curves, or its layer bounds.
export const features = Effect.fn("milestone3.features")(function* (label: string, at: FrameAt) {
  const start = mask(at(3), regions.cube, blue);
  const peak = mask(at(18), regions.cube, blue);
  const end = mask(at(33), regions.cube, blue);
  const front = mask(at(3), regions.ring, red);
  const side = mask(at(38), regions.ring, red);
  const launch = mask(at(6), regions.spring, green);
  const overshoot = mask(at(17), regions.spring, green);
  const settled = mask(at(38), regions.spring, green);
  const badge = mask(at(18), regions.badge, (r, g, b) => r > 190 && g > 150 && b < 140);
  const caption = mask(at(18), regions.title, white);
  const raised = mask(at(57), regions.mono, bright);
  const lowered = mask(at(42), regions.mono, bright);
  const center: Region = [200, 650, 140, 80];

  const gray = mask(
    at(57),
    center,
    (r, g, b) => r > 195 && Math.max(r, g, b) - Math.min(r, g, b) < 8,
  );

  const spill = meanBlue(at(57), [116, 650, 3, 80]);
  const fade = meanBlue(at(67), center) / gray.blue;
  const gradient = meanBlue(at(38), [435, 510, 12, 20]) - meanBlue(at(38), [340, 510, 12, 20]);
  const border = mask(at(38), regions.spring, white);
  const shadow = mask(at(38), [340, 564, 100, 10], (r, g, b) => r > 110 && g < 80 && b > 60);

  const missing = [
    [mask(at(2), regions.cube, blue).count < 100 && start.count > 6000, "timed GLB"],
    [peak.count > 6000 && Math.min(start.y, end.y) > peak.y + 16, "spin_bob translation"],
    [front.count > 3000 && side.count > 1000 && front.span > side.span * 1.6, "PBR torus orbit"],
    [
      launch.count > 4000 &&
        launch.x < 120 &&
        overshoot.x > settled.x + 15 &&
        Math.abs(settled.x - 395) < 4,
      "spring overshoot",
    ],
    [gradient > 55 && border.count > 1200 && shadow.count > 500, "gradient, border and shadow"],
    [badge.count > 7000 && caption.count > 800, "bitmap and caption"],
    [raised.count > 12000 && lowered.y > raised.y + 20, "scene-local GLB time after the cut"],
    [gray.count > 11000, "monochrome grade"],
    [spill > 45 && spill < 130, "blur spill beyond the swatch"],
    [Math.abs(fade - 0.5) < 0.05 && meanBlue(at(71), regions.swatch) < 5, "half and final fade"],
  ] as const;

  yield* Console.log(
    `${label}: cube y ${[start.y, peak.y, end.y].map(Math.round).join("→")}, orbit width ${front.span}→${side.span}, spring x ${[launch.x, overshoot.x, settled.x].map(Math.round).join("→")}, badge/caption ${badge.count}/${caption.count}px, mono y ${Math.round(lowered.y)}→${Math.round(raised.y)}, blur edge ${spill.toFixed(1)}, fade ${fade.toFixed(3)}`,
  );
  const failed = missing.flatMap(([ok, name]) => (ok ? [] : [name]));

  if (failed.length) return yield* failure(`${label}: missing ${failed.join(", ")}`);
});

export const compare = Effect.fn("milestone3.compare")(function* (
  label: string,
  frames: readonly number[],
  preview: FrameAt,
  decoded: FrameAt,
) {
  const rows = frames.map((frame) => {
    const a = preview(frame);
    const b = decoded(frame);
    const stats = imageStats(a, b, width, height);

    const names =
      frame < 39
        ? (["source", "cube", "ring", "spring", "badge", "title"] as const)
        : (["source", "mono", "swatch"] as const);

    const local = names.map((name) => ({
      name,
      mad: meanAbsDiff(crop(a, regions[name]), crop(b, regions[name])),
    }));

    const worst = local.reduce((prev, next) => (next.mad > prev.mad ? next : prev));

    return { frame, ...stats, worst };
  });

  yield* Console.log(
    `${label}: timeline frames ${frames.join(",")}; worst MAD ${Math.max(...rows.map((r) => r.mad)).toFixed(2)}, p99 ${Math.max(...rows.map((r) => r.p99))}, min SSIM ${Math.min(...rows.map((r) => r.ssim)).toFixed(4)}, worst region MAD ${Math.max(...rows.map((r) => r.worst.mad)).toFixed(2)}`,
  );

  for (const { frame, mad, ssim, p99, worst } of rows) {
    if (!(mad < 5 && ssim > 0.96 && p99 < 35 && worst.mad < 9))
      return yield* failure(
        `${label} frame ${frame}: MAD ${mad.toFixed(2)}, SSIM ${ssim.toFixed(4)}, p99 ${p99}, ${worst.name} MAD ${worst.mad.toFixed(2)}`,
      );
  }
});

export const checkVideo = Effect.fn("milestone3.checkVideo")(function* (
  label: string,
  at: FrameAt,
  frames: readonly number[] = samples,
) {
  for (const frame of frames) {
    const rgb = at(frame);
    const flash = frame === 19 || frame === 52;
    const band = meanBlue(rgb, [40, 68, 460, 32]);

    if (flash ? band < 220 : band > 16)
      return yield* failure(`${label}: unexpected sync brightness ${band.toFixed(1)} at ${frame}`);

    if (flash || frame > 63) continue;
    const expected = frame < 39 ? 11 + frame : 47 + frame - 39;
    const barcode = decodeBarcode(rgb, width, height);

    if (barcode !== expected)
      return yield* failure(
        `${label}: frame ${frame} shows source ${barcode}, expected ${expected}`,
      );
  }
});
