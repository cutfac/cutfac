import { describe, expect, test } from "bun:test";

import {
  analyzePlayback,
  bestLag,
  decodeBarcode,
  decodeBoxLeft,
  detectOnsets,
  imageStats,
  meanAbsDiff,
  p99Diff,
  psnr,
  rms,
  rmsRatioDb,
  ssim,
} from "../tools/render-parity-metrics.ts";

function solid(width: number, height: number, r: number, g: number, b: number) {
  const data = new Uint8Array(width * height * 3);

  for (let i = 0; i < width * height; i++) {
    data[i * 3] = r;
    data[i * 3 + 1] = g;
    data[i * 3 + 2] = b;
  }

  return data;
}

function noise(width: number, height: number, seed = 1, amplitude = 60) {
  const data = new Uint8Array(width * height * 3);
  let state = seed;

  for (let i = 0; i < data.length; i++) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    data[i] = 60 + (state % (2 * amplitude + 1)) - amplitude;
  }

  return data;
}

describe("image metrics", () => {
  test("identical images have infinite PSNR, SSIM 1 and zero difference", () => {
    const image = noise(32, 24);
    const stats = imageStats(image, image, 32, 24);

    expect(stats.psnr).toBe(Number.POSITIVE_INFINITY);
    expect(stats.ssim).toBe(1);
    expect(stats.mad).toBe(0);
    expect(stats.p99).toBe(0);
  });

  test("uniform offset matches closed-form PSNR, MAD, P99 and SSIM", () => {
    const a = solid(16, 16, 100, 100, 100);
    const b = solid(16, 16, 110, 110, 110);
    const stats = imageStats(a, b, 16, 16);

    expect(stats.psnr).toBeCloseTo(10 * Math.log10((255 * 255) / 100), 6);
    expect(meanAbsDiff(a, b)).toBe(10);
    expect(p99Diff(a, b)).toBe(10);
    expect(stats.ssim).toBeGreaterThan(0.99);
    expect(stats.ssim).toBeLessThan(1);
  });

  test("noise and shift lower PSNR and SSIM into a measurable range", () => {
    const image = noise(64, 48, 7);
    const noisy = image.map((value, index) => value + ((index * 37) % 21) - 10);
    const shifted = new Uint8Array(image.length);

    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 64; x++) {
        const sourceX = x >= 4 ? x - 4 : 0;
        const at = (y * 64 + x) * 3;
        const from = (y * 64 + sourceX) * 3;

        shifted[at] = image[from] ?? 0;
        shifted[at + 1] = image[from + 1] ?? 0;
        shifted[at + 2] = image[from + 2] ?? 0;
      }
    }

    const noisyStats = imageStats(image, noisy, 64, 48);
    const shiftedStats = imageStats(image, shifted, 64, 48);

    expect(noisyStats.psnr).toBeGreaterThan(15);
    expect(noisyStats.psnr).toBeLessThan(45);
    expect(noisyStats.ssim).toBeLessThan(1);
    expect(noisyStats.ssim).toBeGreaterThan(0.4);
    expect(shiftedStats.psnr).toBeLessThan(noisyStats.psnr + 5);
    expect(shiftedStats.ssim).toBeLessThan(0.98);
    expect(shiftedStats.mad).toBeGreaterThan(0);
    expect(psnr(image, noisy)).toBeCloseTo(noisyStats.psnr, 6);
    expect(ssim(image, shifted, 64, 48)).toBeCloseTo(shiftedStats.ssim, 6);
  });
});

describe("barcode and overlay decode", () => {
  test("decodes the 12-bit frame barcode written by the geq filter", () => {
    const width = 720;
    const height = 1280;
    const rgb = solid(width, height, 16, 16, 16);
    const value = 1234;

    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < width; x++) {
        const bit = Math.floor((x * 12) / width);
        const luma = (value >> bit) & 1 ? 235 : 16;
        const at = (y * width + x) * 3;

        rgb[at] = luma;
        rgb[at + 1] = luma;
        rgb[at + 2] = luma;
      }
    }

    expect(decodeBarcode(rgb, width, height)).toBe(value);
    expect(decodeBarcode(solid(width, height, 255, 255, 255), width, height)).toBe(4095);
    expect(decodeBarcode(solid(width, height, 0, 0, 0), width, height)).toBe(0);
  });

  test("finds the left edge of a colored box on a row", () => {
    const width = 64;
    const height = 32;
    const rgb = solid(width, height, 0, 0, 0);

    for (let y = 8; y < 20; y++) {
      for (let x = 10; x < 26; x++) {
        const at = (y * width + x) * 3;

        rgb[at] = 0;
        rgb[at + 1] = 0;
        rgb[at + 2] = 255;
      }
    }

    expect(decodeBoxLeft(rgb, width, height, 12, "blue")).toBe(10);
    expect(decodeBoxLeft(rgb, width, height, 4, "blue")).toBeNull();
    expect(decodeBoxLeft(rgb, width, height, 12, "red")).toBeNull();
  });
});

describe("audio helpers", () => {
  test("finds burst onsets after silence", () => {
    const samples = new Float64Array(3000);

    for (const onset of [200, 1200, 2200])
      for (let i = 0; i < 20; i++) samples[onset + i] = Math.cos(i / 2) * 0.5;

    expect(detectOnsets(samples, { threshold: 0.1, silenceSamples: 100 })).toEqual([
      200, 1200, 2200,
    ]);
  });

  test("recovers a known lag between two signals", () => {
    const sampleRate = 4000;
    const exported = new Float64Array(8000);

    for (let i = 0; i < exported.length; i++) {
      exported[i] = Math.sin((2 * Math.PI * 170 * i) / sampleRate) + Math.sin(i * 0.013) * 0.4;
    }

    const delay = 50;
    const preview = new Float64Array(exported.length);

    for (let i = delay; i < preview.length; i++) preview[i] = exported[i - delay] ?? 0;

    const result = bestLag(preview, exported, sampleRate, {
      maxLagSeconds: 0.05,
      windowSeconds: 0.5,
    });

    expect(Math.abs(result.lagSamples - delay)).toBeLessThanOrEqual(1);
    expect(result.correlation).toBeGreaterThan(0.9);
  });

  test("reports RMS ratio in decibels", () => {
    const samples = Float64Array.from(noise(1000, 1, 3, 50), (value) => (value - 60) / 60);

    expect(rmsRatioDb(rms(samples), rms(samples))).toBeCloseTo(0, 6);
    expect(rmsRatioDb(rms(samples.map((value) => value * 0.5)), rms(samples))).toBeCloseTo(
      20 * Math.log10(0.5),
      4,
    );
  });
});

describe("playback summary", () => {
  test("counts dropped clock frames, repeated pictures, flash times and video-vs-expected offsets", () => {
    const samples = [
      { t: 0, clock: 0, source: 0, overlay: null, flash: true, overlayFlash: false },
      { t: 16, clock: 0.0167, source: null, overlay: null, flash: true, overlayFlash: false },
      { t: 66, clock: 0.0667, source: 2, overlay: null, flash: false, overlayFlash: false },
      { t: 100, clock: 0.1, source: 3, overlay: null, flash: false, overlayFlash: false },
      { t: 133, clock: 0.1334, source: 3, overlay: null, flash: false, overlayFlash: false },
    ];

    const result = analyzePlayback(samples, {
      filmFrames: 10,
      fpsNum: 30,
      fpsDen: 1,
      expectedSource: (clock) => Math.floor(clock * 30 + 1e-6),
      filmFrameOfSource: (source) => source,
    });

    expect(result.expectedFrames).toBe(5);
    expect(result.shownFrames).toBe(4);
    expect(result.droppedFrames).toBe(1);
    expect(result.repeatedFrames).toBe(1);
    expect(result.sourceSamples).toBe(3);
    expect(result.sourceMismatches).toBe(1);
    expect(result.flashTimes).toEqual([0]);
    expect(result.videoExpected.p95).toBe(1);
  });

  test("measures video-vs-overlay offsets over modulo-wrapped layers", () => {
    const samples = [
      { t: 0, clock: 0.02, source: 0, overlay: 0, flash: false, overlayFlash: false },
      { t: 34, clock: 0.06, source: 2, overlay: 1, flash: false, overlayFlash: false },
      { t: 67, clock: 0.1, source: 3, overlay: 3, flash: false, overlayFlash: false },
    ];

    const result = analyzePlayback(samples, {
      filmFrames: 10,
      fpsNum: 30,
      fpsDen: 1,
      expectedSource: (clock) => Math.floor(clock * 30 + 1e-6),
      filmFrameOfSource: (source) => source,
      unwrapOverlay: (raw, clockFrame) => raw + 4 * Math.round((clockFrame - raw) / 4),
    });

    expect(result.videoOverlay.count).toBe(3);
    expect(result.videoOverlay.max).toBe(1);
    expect(result.videoOverlay.p50).toBe(0);
  });
});
