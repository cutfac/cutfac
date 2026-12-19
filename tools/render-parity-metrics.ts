export interface ImageStats {
  readonly psnr: number;
  readonly ssim: number;
  readonly mad: number;
  readonly p99: number;
}

const C1 = (0.01 * 255) ** 2;

const C2 = (0.03 * 255) ** 2;

const SSIM_WINDOW = 8;

const SSIM_STRIDE = 4;

const BARCODE_BITS = 12;

function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;

  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;

  return true;
}

export function psnr(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) throw new Error("psnr length mismatch");

  if (sameBytes(a, b)) return Number.POSITIVE_INFINITY;

  let sum = 0;

  for (let i = 0; i < a.length; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);

    sum += d * d;
  }

  return 10 * Math.log10((255 * 255) / (sum / a.length));
}

export function meanAbsDiff(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) throw new Error("meanAbsDiff length mismatch");

  let sum = 0;

  for (let i = 0; i < a.length; i++) sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));

  return sum / a.length;
}

export function p99Diff(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) throw new Error("p99Diff length mismatch");

  const counts = new Uint32Array(256);

  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));

    counts[d] = (counts[d] ?? 0) + 1;
  }

  const target = Math.max(1, Math.ceil(a.length * 0.99));
  let total = 0;

  for (let value = 0; value < 256; value++) {
    total += counts[value] ?? 0;

    if (total >= target) return value;
  }

  return 255;
}

function lumaPlane(rgb: Uint8Array, width: number, height: number) {
  const plane = new Float32Array(width * height);

  for (let pixel = 0; pixel < width * height; pixel++) {
    const at = pixel * 3;

    plane[pixel] =
      0.2126 * (rgb[at] ?? 0) + 0.7152 * (rgb[at + 1] ?? 0) + 0.0722 * (rgb[at + 2] ?? 0);
  }

  return plane;
}

function positions(length: number, size: number, stride: number) {
  const result: number[] = [];
  const last = length - size;

  for (let at = 0; at <= last; at += stride) result.push(at);

  if (last >= 0 && result.at(-1) !== last) result.push(last);

  return result;
}

/** Luma SSIM over sliding 8×8 windows with stride 4, averaged over every window. */
export function ssim(a: Uint8Array, b: Uint8Array, width: number, height: number): number {
  if (a.length !== width * height * 3 || b.length !== width * height * 3)
    throw new Error("ssim size mismatch");

  if (sameBytes(a, b)) return 1;

  const pa = lumaPlane(a, width, height);
  const pb = lumaPlane(b, width, height);

  if (width < SSIM_WINDOW || height < SSIM_WINDOW) {
    const n = pa.length;
    let ma = 0;
    let mb = 0;

    for (let i = 0; i < n; i++) {
      ma += pa[i] ?? 0;
      mb += pb[i] ?? 0;
    }

    ma /= n;
    mb /= n;

    let va = 0;
    let vb = 0;
    let cov = 0;

    for (let i = 0; i < n; i++) {
      const da = (pa[i] ?? 0) - ma;
      const db = (pb[i] ?? 0) - mb;

      va += da * da;
      vb += db * db;
      cov += da * db;
    }

    va /= n;
    vb /= n;
    cov /= n;

    return ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
  }

  const xs = positions(width, SSIM_WINDOW, SSIM_STRIDE);
  const ys = positions(height, SSIM_WINDOW, SSIM_STRIDE);
  const area = SSIM_WINDOW * SSIM_WINDOW;
  let total = 0;

  for (const y0 of ys) {
    for (const x0 of xs) {
      let sa = 0;
      let sb = 0;
      let saa = 0;
      let sbb = 0;
      let sab = 0;

      for (let y = y0; y < y0 + SSIM_WINDOW; y++) {
        const row = y * width;

        for (let x = x0; x < x0 + SSIM_WINDOW; x++) {
          const va = pa[row + x] ?? 0;
          const vb = pb[row + x] ?? 0;

          sa += va;
          sb += vb;
          saa += va * va;
          sbb += vb * vb;
          sab += va * vb;
        }
      }

      const ma = sa / area;
      const mb = sb / area;
      const varA = Math.max(0, saa / area - ma * ma);
      const varB = Math.max(0, sbb / area - mb * mb);
      const cov = sab / area - ma * mb;

      total +=
        ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (varA + varB + C2));
    }
  }

  return total / (xs.length * ys.length);
}

export function imageStats(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  height: number,
): ImageStats {
  return {
    psnr: psnr(a, b),
    ssim: ssim(a, b, width, height),
    mad: meanAbsDiff(a, b),
    p99: p99Diff(a, b),
  };
}

export function barcodeRow(height: number, sourceHeight = 1280): number {
  return Math.min(height - 1, Math.round((32 * height) / sourceHeight));
}

export function decodeBarcode(rgb: Uint8Array, width: number, height: number): number {
  const y = barcodeRow(height);
  let value = 0;

  for (let bit = 0; bit < BARCODE_BITS; bit++) {
    const x = Math.min(width - 1, Math.floor(((bit + 0.5) * width) / BARCODE_BITS));
    const at = (y * width + x) * 3;
    const lum = 0.2126 * (rgb[at] ?? 0) + 0.7152 * (rgb[at + 1] ?? 0) + 0.0722 * (rgb[at + 2] ?? 0);

    if (lum > 128) value |= 1 << bit;
  }

  return value;
}

export type BoxColor = "red" | "green" | "blue" | "yellow";

function matchesColor(r: number, g: number, b: number, color: BoxColor) {
  switch (color) {
    case "red":
      return r > 160 && r - g > 80 && r - b > 80;
    case "green":
      return g > 130 && g - r > 60 && g - b > 60;
    case "blue":
      return b > 160 && b - r > 80 && b - g > 80;
    case "yellow":
      return r > 160 && g > 140 && b < 120 && r - b > 80 && g - b > 60;
  }
}

export function decodeBoxLeft(
  rgb: Uint8Array,
  width: number,
  height: number,
  row: number,
  color: BoxColor,
): number | null {
  const y = Math.min(height - 1, Math.max(0, Math.round(row)));
  const run = 3;
  let count = 0;

  for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 3;

    if (matchesColor(rgb[at] ?? 0, rgb[at + 1] ?? 0, rgb[at + 2] ?? 0, color)) {
      count++;

      if (count >= run) return x - run + 1;
    } else count = 0;
  }

  return null;
}

export {
  bestLag,
  detectOnsets,
  rms,
  rmsRatioDb,
  type LagResult,
  type OnsetOptions,
} from "./render-parity-audio-metrics.ts";

export {
  analyzePlayback,
  distribution,
  type Distribution,
  type PlaybackAnalysis,
  type PlaybackSampleLike,
  type PlaybackSpec,
} from "./render-parity-playback.ts";
