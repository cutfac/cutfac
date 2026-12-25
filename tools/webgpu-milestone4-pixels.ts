import { Console, Effect } from "effect";

import { failure } from "./render-parity-error.ts";
import { decodeBarcode, imageStats } from "./render-parity-metrics.ts";
import { film, partial } from "./webgpu-milestone4-fixture.ts";

const { width, height } = film;

export const frameBytes = width * height * 3;

export const stripBytes = 48 * 36 * 3;

export type Pictures = ReadonlyMap<number, Uint8Array>;

export const samples = Array.from({ length: 900 }, (_, i) => i).filter(
  (i) => [0, 15, 30, 45, 75, 89].includes(i % 90) || i === partial.from || i === partial.until - 1,
);

export const checkStrips = Effect.fn("milestone4.checkStrips")(function* (
  label: string,
  strips: Uint8Array,
  from: number,
) {
  const flashes: number[] = [];

  for (let i = 0; i < strips.length / stripBytes; i++) {
    const frame = i + from;

    const source =
      (film.scenes[Math.floor(frame / 90)]?.video?.offset ?? Number.NaN) + (frame % 90);

    const strip = strips.subarray(i * stripBytes, (i + 1) * stripBytes);
    const seen = decodeBarcode(strip, 48, 36);

    if (seen !== source)
      return yield* failure(`${label} frame ${frame}: source ${seen}, expected ${source}`);
    const flash = source % 30 === 0;
    const level = strip[26 * 48 * 3 + 72] ?? Number.NaN;

    if (!(flash ? level > 220 : level < 16))
      return yield* failure(`${label} frame ${frame}: unexpected flash level ${level}`);

    if (flash) flashes.push(i);
  }

  return flashes;
});

function pixels(
  rgb: Uint8Array,
  x: number,
  y: number,
  w: number,
  h: number,
  test: (r: number, g: number, b: number) => boolean,
) {
  let count = 0;
  let sumY = 0;

  for (let row = y; row < y + h; row++) {
    for (let col = x; col < x + w; col++) {
      const i = (row * width + col) * 3;

      if (!test(rgb[i] ?? 0, rgb[i + 1] ?? 0, rgb[i + 2] ?? 0)) continue;
      count++;
      sumY += row;
    }
  }

  return { count, y: sumY / count };
}

const red = (r: number, g: number, b: number) => r > 115 && r > g + 50 && r > b + 40;

const green = (r: number, g: number) => g > 160 && g > r + 100;

const blue = (r: number, g: number, b: number) => b > 115 && b > r + 55 && b > g + 20;

const gray = (r: number, g: number, b: number) =>
  r > 140 && Math.max(r, g, b) - Math.min(r, g, b) < 10;

export const checkPictures = Effect.fn("milestone4.checkPictures")(function* (
  label: string,
  pictures: Pictures,
  edited: boolean,
  model: boolean,
) {
  const centers = new Map<number, number>();

  for (const [frame, rgb] of pictures) {
    const shot = Math.floor(frame / 90);
    const local = frame % 90;
    const marker = shot === 8 ? gray : shot === 3 && edited ? red : green;
    const x = Math.round(226 + (112 * local) / 89);

    if (pixels(rgb, x - 32, 52, 64, 28, marker).count < 1600)
      return yield* failure(
        `${label} frame ${frame}: missing moving marker at ${x} or wrong color`,
      );

    if (pixels(rgb, 190, 163, 184, 48, (r, g, b) => Math.min(r, g, b) > 135).count < 100)
      return yield* failure(`${label} frame ${frame}: missing caption`);

    if (
      shot !== 8 &&
      pixels(rgb, 232, 98, 100, 60, (r, g, b) => r > 190 && g > 150 && b < 145).count < 1800
    )
      return yield* failure(`${label} frame ${frame}: missing badge`);

    if (shot !== 5) continue;
    const cube = pixels(rgb, 6, 42, 168, 168, model ? red : blue);

    if (cube.count < 2400) return yield* failure(`${label} frame ${frame}: missing or stale GLB`);
    centers.set(local, cube.y);
  }

  const low = Math.min(...[0, 30].map((i) => centers.get(i) ?? Number.NaN));
  const high = Math.max(...[15, 45, 75].map((i) => centers.get(i) ?? Number.NaN));

  if (!(low > high + 10))
    return yield* failure(`${label}: expected looping GLB bob, y=${low}→${high}`);
});

export const compare = Effect.fn("milestone4.compare")(function* (
  label: string,
  reference: Pictures,
  current: Pictures,
  changedShot?: number,
) {
  let min = 1;
  let worst = 0;
  let compared = 0;

  for (const [frame, rgb] of current) {
    const prior = reference.get(frame);

    if (!prior) return yield* failure(`${label}: missing reference frame ${frame}`);

    // The independent color checks above cover the intentional edit.
    if (Math.floor(frame / 90) === changedShot) continue;
    const { mad, ssim, p99 } = imageStats(prior, rgb, width, height);

    if (!(ssim > 0.96 && mad < 5 && p99 < 35))
      return yield* failure(`${label} frame ${frame}: SSIM ${ssim}, MAD ${mad}, p99 ${p99}`);
    min = Math.min(min, ssim);
    worst = Math.max(worst, mad);
    compared++;
  }

  yield* Console.log(
    `${label}: ${compared} frames, min SSIM ${min.toFixed(4)}, max MAD ${worst.toFixed(2)}`,
  );
});
