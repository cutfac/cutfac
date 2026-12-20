import { Effect, Option } from "effect";

import type { SourceColor } from "./compositionSource.ts";
import type { CutfacError } from "./errors.ts";
import { filterPath } from "./filterPath.ts";
import { Workspace } from "./workspace.ts";

export type HdrTransfer = "hlg" | "pq";

export type HdrSource = {
  readonly transfer: HdrTransfer;
  readonly primaries: "bt2020" | "bt709";
  readonly matrix: "bt2020" | "bt709" | "bt601";
  readonly range: "limited" | "full";
};

export const HDR_LUT_VERSION = 1;

/** BT.2100 defines BT.2020 primaries and the BT.2020 NCL matrix, so other tags fall back to it. */
export const hdrSource = (color: SourceColor): Option.Option<HdrSource> => {
  if (color.transfer === "sdr") return Option.none();

  return Option.some({
    transfer: color.transfer,
    primaries: color.primaries === "bt709" ? "bt709" : "bt2020",
    matrix: color.matrix === "bt709" || color.matrix === "bt601" ? color.matrix : "bt2020",
    range: color.range,
  });
};

export const hdrLutSize = 33;

const REFERENCE_WHITE_NITS = 203;

const PEAK_LUMINANCE_NITS = 1000;

const Y_REC2020 = [0.2627, 0.678, 0.0593] as const;

const Y_BT709 = [0.21263878, 0.71517007, 0.07219115] as const;

const HLG_A = 0.17883277;

const HLG_B = 0.28466892;

const HLG_C = 0.55991073;

const PQ_C1 = 3424 / 4096;

const PQ_C2 = (2413 / 4096) * 32;

const PQ_C3 = (2392 / 4096) * 32;

const PQ_M1 = 2610 / 4096 / 4;

const PQ_M2 = (2523 / 4096) * 128;

type Matrix = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const multiply = (matrix: Matrix, [r, g, b]: readonly [number, number, number]) => {
  const [x = 0, y = 0, z = 0] = matrix.map((row) => row[0] * r + row[1] * g + row[2] * b);

  return [x, y, z] as const;
};

// BT.2020 linear RGB to BT.709 (sRGB) linear RGB, from the ITU primaries.
const TO_BT709: Matrix = [
  [1.660491, -0.587641, -0.07285],
  [-0.12455, 1.1329, -0.00835],
  [-0.018151, -0.100579, 1.11873],
];

const TO_REC2020: Matrix = [
  [0.6274038, 0.32928291, 0.04331329],
  [0.06909702, 0.9195402, 0.01136278],
  [0.01639155, 0.08801342, 0.89559504],
];

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

const inverseHlgOetf = (value: number) => {
  const v = clamp01(value);

  return v <= 0.5 ? (v * v) / 3 : (Math.exp((v - HLG_C) / HLG_A) + HLG_B) / 12;
};

const pqEotf = (value: number) => {
  const v = clamp01(value);
  const p = Math.pow(v, 1 / PQ_M2);

  return Math.pow(Math.max(p - PQ_C1, 0) / (PQ_C2 - PQ_C3 * p), 1 / PQ_M1);
};

const toReferenceWhite = (source: HdrSource, r: number, g: number, b: number) => {
  if (source.transfer === "pq") {
    const scale = 10000 / REFERENCE_WHITE_NITS;

    return [pqEotf(r) * scale, pqEotf(g) * scale, pqEotf(b) * scale] as const;
  }

  const er = inverseHlgOetf(r);
  const eg = inverseHlgOetf(g);
  const eb = inverseHlgOetf(b);
  const weights = source.primaries === "bt709" ? Y_BT709 : Y_REC2020;
  const luminance = weights[0] * er + weights[1] * eg + weights[2] * eb;

  const scale =
    luminance > 0 ? Math.pow(luminance, 0.2) * (PEAK_LUMINANCE_NITS / REFERENCE_WHITE_NITS) : 0;

  return [er * scale, eg * scale, eb * scale] as const;
};

// Skia's Reference White Tone Mapping Operator (SkHdrAgtm.cpp PopulateUsingRwtmo): a quadratic
// Bezier from the reference white knee (1, 0.5) to the peak (1000/203, 1), unchanged below the knee.
const X_MAX = PEAK_LUMINANCE_NITS / REFERENCE_WHITE_NITS;

const Y_WHITE = 1 - 0.5 * Math.min(Math.log2(X_MAX) / Math.log2(1000 / 203), 1);

const KAPPA = 0.65;

const X_MID = 1 - KAPPA + KAPPA / Y_WHITE;

const Y_MID = (1 - KAPPA) * Y_WHITE + KAPPA;

const A_X = 1 - 2 * X_MID + X_MAX;

const A_Y = Y_WHITE - 2 * Y_MID + 1;

const B_X = 2 * X_MID - 2;

const B_Y = 2 * Y_MID - 2 * Y_WHITE;

const toneGain = (m: number) => {
  if (m <= 1) return Y_WHITE;

  if (m >= X_MAX) return 1 / m;

  const discriminant = B_X * B_X - 4 * A_X * (1 - m);
  const t = (-B_X + Math.sqrt(Math.max(discriminant, 0))) / (2 * A_X);

  return (Y_WHITE + t * (B_Y + t * A_Y)) / m;
};

const encodeSrgb = (value: number) => {
  const v = clamp01(value);

  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
};

/** Maps BT.2100 signal RGB in [0, 1] to SDR BT.709-encoded RGB in [0, 1], as Chromium shows it. */
export function hdrToSdr(
  input: HdrSource | HdrTransfer,
  rgb: readonly [number, number, number],
): [number, number, number] {
  const source: HdrSource =
    input === "hlg" || input === "pq"
      ? { transfer: input, primaries: "bt2020", matrix: "bt2020", range: "limited" }
      : input;

  const linear = toReferenceWhite(source, rgb[0], rgb[1], rgb[2]);
  // Skia's RWTMO applies its gain in Rec2020 linear space, then returns to the output gamut.
  const working = source.primaries === "bt709" ? multiply(TO_REC2020, linear) : linear;
  const max = Math.max(working[0], working[1], working[2]);
  const gain = max > 0 ? toneGain(max) : 0;
  const mapped: [number, number, number] = [linear[0] * gain, linear[1] * gain, linear[2] * gain];
  const out = source.primaries === "bt709" ? mapped : multiply(TO_BT709, mapped);

  return [encodeSrgb(out[0]), encodeSrgb(out[1]), encodeSrgb(out[2])];
}

export function hdrLutCube(source: HdrSource) {
  const size = hdrLutSize;
  const step = 1 / (size - 1);

  const lines = [
    `TITLE "Cutfac ${source.transfer.toUpperCase()} ${source.primaries.toUpperCase()} BT.2100 to BT.709 SDR v${HDR_LUT_VERSION}"`,
    `LUT_3D_SIZE ${size}`,
    "DOMAIN_MIN 0 0 0",
    "DOMAIN_MAX 1 1 1",
  ];

  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const [outR, outG, outB] = hdrToSdr(source, [r * step, g * step, b * step]);
        lines.push(`${outR.toFixed(6)} ${outG.toFixed(6)} ${outB.toFixed(6)}`);
      }
    }
  }

  return `${lines.join("\n")}\n`;
}

const lutFile = (source: HdrSource) =>
  `hdr-${source.transfer}-${source.primaries}-to-srgb-bt709-v${HDR_LUT_VERSION}.cube`;

const cubes = new Map<string, string>();

const cubeFor = (source: HdrSource) => {
  const key = `${source.transfer}-${source.primaries}-v${HDR_LUT_VERSION}`;
  const cached = cubes.get(key);

  if (cached !== undefined) return cached;

  const cube = hdrLutCube(source);

  cubes.set(key, cube);

  return cube;
};

/**
 * Writes the BT.2100 → BT.709 SDR 3D LUT (.cube) for `source` under `dir` unless that file already
 * exists, and returns its absolute path. The cube is generated once per transfer/primaries/version.
 */
export const hdrLut: (
  dir: string,
  source: HdrSource,
) => Effect.Effect<string, CutfacError, Workspace> = Effect.fn("hdr.lut")(function* (
  dir: string,
  source: HdrSource,
) {
  const ws = yield* Workspace;
  const file = `${dir}/${lutFile(source)}`;

  return yield* ws.exclusive(
    `hdr-lut:${file}`,
    Effect.gen(function* () {
      if (!(yield* ws.exists(file))) yield* ws.writeText(file, cubeFor(source));

      return yield* ws.abs(file);
    }),
  );
});

/** FFmpeg filter chain fragment that maps decoded HLG/PQ video to RGB in BT.709 SDR. */
export const hdrFilter = (lutPath: string, source: HdrSource) =>
  `scale=in_color_matrix=${source.matrix}:in_range=${source.range === "full" ? "pc" : "tv"}:flags=bilinear+accurate_rnd+full_chroma_int,format=gbrp16le,lut3d=file=${filterPath(lutPath)}:interp=tetrahedral`;
