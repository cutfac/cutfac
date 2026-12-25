import { Console, Effect } from "effect";

import { failure } from "./render-parity-error.ts";
import { imageStats, meanAbsDiff } from "./render-parity-metrics.ts";

const width = 640;

const height = 360;

export const frameBytes = width * height * 3;

export const checkStamp = Effect.fn("milestone6.checkStamp")(function* (
  label: string,
  levels: Uint8Array,
  expected: number,
) {
  let ordinal = 0;

  for (const [cell, level] of levels.entries()) {
    if (level > 50 && level < 160)
      return yield* failure(`${label}: ambiguous stamp cell ${cell} (${level})`);

    if (level >= 160) ordinal |= 1 << cell;
  }

  if (ordinal !== 1024 + expected)
    return yield* failure(
      `${label}: source ${ordinal & 1023}, expected ${expected}; white/black references ${levels[10]}/${levels[11]}`,
    );
});

function pixel(rgb: Uint8Array, x: number, y: number) {
  const at = (width * y + x) * 3;

  return [rgb[at] ?? 0, rgb[at + 1] ?? 0, rgb[at + 2] ?? 0] as const;
}

function cubeCenter(rgb: Uint8Array) {
  let sum = 0;
  let count = 0;

  for (let y = 54; y < 234; y++) {
    for (let x = 30; x < 210; x++) {
      const [r, g, b] = pixel(rgb, x, y);

      if (b > 100 && b > r + 78 && b > g + 24) {
        count++;
        sum += y;
      }
    }
  }

  return count > 2200 ? sum / count : Number.NaN;
}

function marker(rgb: Uint8Array, center: number) {
  const green = [];

  for (let x = 0; x < width; x++) {
    const [r, g, b] = pixel(rgb, x, 288);

    if (g > 170 && g > r + 115 && g > b + 65) green.push(x);
  }

  const x = green.reduce((sum, v) => sum + v, 0) / green.length;
  const gradient = pixel(rgb, center + 30, 288)[2] - pixel(rgb, center - 30, 288)[2];
  const border = Math.min(...pixel(rgb, center, 262));

  return green.length > 80 && Math.abs(x - center) < 5 && gradient > 25 && border > 135;
}

const features = Effect.fn("milestone6.features")(function* (
  label: string,
  frame: number,
  rgb: Uint8Array,
  expected: number,
) {
  const row = (x: number) => pixel(rgb, x, 15)[1];

  const levels = Uint8Array.from({ length: 12 }, (_, i) =>
    row(Math.floor(((i + 0.5) * width) / 12)),
  );

  yield* checkStamp(label, levels, expected);

  // −½ EV brings white to ~219. Blur spreads the fixed white/black transition over several pixels.
  const white = row(560);
  const edge = Array.from({ length: 20 }, (_, i) => row(577 + i)).filter((n) => n > 25 && n < 190);

  if (white < 195 || white > 240 || edge.length < 3)
    return yield* failure(
      `${label}: expected grade and blur, white ${white}, edge ${edge.length}px`,
    );
  const local = frame < 210 ? frame : (frame - 210) % 60;
  const x = Math.round(120 + (400 * local) / (frame < 210 ? 209 : 59));

  if (!marker(rgb, x)) return yield* failure(`${label}: missing styled green marker at x=${x}`);
  const y = cubeCenter(rgb);

  if (!Number.isFinite(y)) return yield* failure(`${label}: missing blue GLB`);

  return y;
});

function footage(rgb: Uint8Array) {
  const out = new Uint8Array(400 * 160 * 3);

  for (let y = 0; y < 160; y++) {
    const offset = ((64 + y) * width + 228) * 3;
    out.set(rgb.subarray(offset, offset + 1200), y * 1200);
  }

  return out;
}

export const compare = Effect.fn("milestone6.compare")(function* (
  label: string,
  pictures: readonly { frame: number; decoded: Uint8Array; preview: Uint8Array }[],
  truth: readonly number[],
) {
  const rows = [];

  for (const { frame, preview, decoded } of pictures) {
    const expected = truth[frame] ?? Number.NaN;
    const sample = `${label} frame ${frame}`;
    const a = yield* features(`preview frame ${frame}`, frame, preview, expected);
    const b = yield* features(sample, frame, decoded, expected);
    const { mad, ssim, p99 } = imageStats(preview, decoded, width, height);

    if (!(mad < 5 && ssim > 0.96 && p99 < 35 && Math.abs(a - b) < 3))
      return yield* failure(
        `${sample}: preview vs export MAD ${mad.toFixed(2)}, SSIM ${ssim.toFixed(4)}, p99 ${p99}, GLB y ${a.toFixed(1)}/${b.toFixed(1)}`,
      );
    rows.push({ frame, a, b, mad, ssim, p99, video: footage(decoded) });
  }

  for (const [bottom, top] of [
    [0, 17],
    [209, 196],
    [210, 227],
    [270, 287],
  ] as const) {
    const low = rows.find((r) => r.frame === bottom);
    const high = rows.find((r) => r.frame === top);

    if (!low || !high) continue;

    if (!(low.a > high.a + 8 && low.b > high.b + 8))
      return yield* failure(`${label}: missing GLB bob between frames ${bottom} and ${top}`);

    if (meanAbsDiff(low.video, high.video) < 0.6)
      return yield* failure(`${label}: frozen footage between frames ${bottom} and ${top}`);
  }

  yield* Console.log(
    `${label}: ${rows.length} preview/export pairs, min SSIM ${Math.min(...rows.map((r) => r.ssim)).toFixed(4)}, max MAD ${Math.max(...rows.map((r) => r.mad)).toFixed(2)}, max p99 ${Math.max(...rows.map((r) => r.p99))}; moving footage, GLB, marker, grade and blur verified`,
  );
});
