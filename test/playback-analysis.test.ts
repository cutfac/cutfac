import { expect, test } from "bun:test";

import {
  pictureAt,
  secondsAt,
  timeline,
  totalFrames,
  type Composition,
} from "../src/core/composition.ts";
import { CASES, SOURCE_FPS, type ParityCase } from "../tools/render-parity-cases.ts";
import { playbackExpectation } from "../tools/render-parity-expectation.ts";
import {
  analyzePlayback,
  distribution,
  playbackProblems,
  type PlaybackAnalysis,
  type PlaybackSampleLike,
} from "../tools/render-parity-playback.ts";

const caseOf = (name: string): ParityCase => {
  const found = CASES.find((entry) => entry.name === name);

  if (found === undefined) throw new Error(`Missing case ${name}`);

  return found;
};

const sourceFpsOf = (src: string) => {
  if (src === "bar24.mp4") return 24;

  if (src === "bar2997.mp4") return 30000 / 1001;

  return 30;
};

function sourceAtFrame(film: Composition, frame: number): number | null {
  const shot = timeline(film).find((entry) => frame >= entry.from && frame < entry.until);
  const video = shot?.scene.video;

  if (shot === undefined || video === undefined) return null;

  const target = secondsAt(film.fps, pictureAt(video, frame - shot.from));

  return Math.floor(target * sourceFpsOf(video.src) + 1e-6);
}

function exactSamples(
  film: Composition,
  fractions: readonly number[],
  overlay?: (frame: number) => number | null,
): PlaybackSampleLike[] {
  const rate = film.fps.num / film.fps.den;
  const samples: PlaybackSampleLike[] = [];

  for (let frame = 0; frame < totalFrames(film); frame++) {
    const source = sourceAtFrame(film, frame);

    for (const fraction of fractions) {
      samples.push({
        t: (frame + fraction) * (1000 / 60),
        clock: (frame + fraction) / rate,
        source,
        overlay: overlay?.(frame) ?? null,
        flash: false,
        overlayFlash: false,
      });
    }
  }

  return samples;
}

test("expected sources follow the pictureAt-aligned frame time for each case", () => {
  const speed = playbackExpectation(caseOf("speed"));
  const fps24 = playbackExpectation(caseOf("fps24"));
  const speed24 = playbackExpectation(caseOf("speed24"));

  expect(speed.expectedSource(0)).toBe(0);
  expect(speed.expectedSource(1 / 30)).toBe(1);
  expect(speed.expectedSource(2 / 30)).toBe(3);
  expect(speed.expectedSource(3 / 30)).toBe(4);

  expect(fps24.expectedSource(0)).toBe(0);
  expect(fps24.expectedSource(1 / 30)).toBe(0);
  expect(fps24.expectedSource(2 / 30)).toBe(1);
  expect(fps24.expectedSource(3 / 30)).toBe(2);
  expect(fps24.expectedSource(89 / 30)).toBe(71);

  // 24 fps source at 1.5x in a 30 fps film: frame 1 shows source frame 0, not 1.
  expect(speed24.expectedSource(0)).toBe(0);
  expect(speed24.expectedSource(1 / 30)).toBe(0);
  expect(speed24.expectedSource(2 / 30)).toBe(2);
  expect(speed24.expectedSource(3 / 30)).toBe(3);
  expect(speed24.expectedSource(60 / 30)).toBe(0);
  expect(speed24.expectedSource(63 / 30)).toBe(1);
});

test("an exact frame-quantized preview reports no source mismatch or drops", () => {
  for (const [name, fractions] of [
    ["speed", [0.15, 0.63]],
    ["fps24", [0.29, 0.79]],
    ["speed24", [0.15, 0.63]],
  ] as const) {
    const spec = playbackExpectation(caseOf(name));
    const samples = exactSamples(caseOf(name).film, fractions);
    const analysis = analyzePlayback(samples, spec);

    expect(analysis.sourceMismatches).toBe(0);
    expect(analysis.sourceOffset.max).toBe(0);
    expect(analysis.droppedFrames).toBe(0);
    expect(playbackProblems(analysis)).toEqual([]);
  }
});

test("a late sample in a composition frame expects the frame-boundary source frame", () => {
  const spec = playbackExpectation(caseOf("speed"));
  const frame = 1;
  const expected = sourceAtFrame(caseOf("speed").film, frame);

  expect(spec.expectedSource(frame / 30)).toBe(expected);
  expect(spec.expectedSource((frame + 0.63) / 30)).not.toBe(expected);

  const analysis = analyzePlayback(
    [0.15, 0.63].map((fraction) => ({
      t: 0,
      clock: (frame + fraction) / 30,
      source: expected,
      overlay: null,
      flash: false,
      overlayFlash: false,
    })),
    spec,
  );

  expect(analysis.sourceMismatches).toBe(0);
});

test("a video whose frames drift off the composition clock is still reported", () => {
  const spec = playbackExpectation(caseOf("speed"));

  const samples = exactSamples(caseOf("speed").film, [0.15, 0.63]).map((sample, index) =>
    index % 4 === 0 && sample.source !== null ? { ...sample, source: sample.source + 1 } : sample,
  );

  const analysis = analyzePlayback(samples, spec);

  expect(analysis.sourceMismatches).toBeGreaterThan(0);
  expect(playbackProblems(analysis).some((problem) => problem.startsWith("sourceMismatch="))).toBe(
    true,
  );
});

test("an overlay aligned with the exact source frame keeps the sync metrics at zero", () => {
  const parityCase = caseOf("sync");
  const modulus = 90;
  const spec = playbackExpectation(parityCase);
  const samples = exactSamples(parityCase.film, [0.15, 0.63], (frame) => frame % modulus);
  const analysis = analyzePlayback(samples, spec);

  expect(analysis.sourceMismatches).toBe(0);
  expect(analysis.videoOverlay.max).toBe(0);
  expect(analysis.repeatedFrames).toBe(0);
  expect(analysis.droppedFrames).toBe(0);
  expect(playbackProblems(analysis)).toEqual([]);
});

test("every video source used by CASES has a known source fps", () => {
  const videoSources = new Set(
    CASES.flatMap((entry) => entry.media).filter((media) => /\.(mp4|mov|m4v|webm)$/.test(media)),
  );

  expect(videoSources.size).toBeGreaterThan(0);
  expect([...videoSources].filter((src) => !SOURCE_FPS.has(src))).toEqual([]);
});

test("playback problems gate source mismatches, drops and overlay offsets only", () => {
  const clean: PlaybackAnalysis = {
    expectedFrames: 1,
    shownFrames: 1,
    droppedFrames: 0,
    repeatedFrames: 0,
    sourceSamples: 1,
    sourceMismatches: 0,
    sourceOffset: distribution([0]),
    videoOverlay: distribution([]),
    videoExpected: distribution([0]),
    flashTimes: [],
    overlayFlashTimes: [],
  };

  expect(playbackProblems(clean)).toEqual([]);
  expect(playbackProblems({ ...clean, repeatedFrames: 5 })).toEqual([]);
  expect(playbackProblems({ ...clean, videoExpected: distribution([0, 0, 1]) })).toEqual([]);
  expect(playbackProblems({ ...clean, droppedFrames: 2 })).toEqual(["dropped=2"]);
  expect(playbackProblems({ ...clean, sourceMismatches: 1 })).toEqual(["sourceMismatch=1/1"]);
  expect(playbackProblems({ ...clean, videoOverlay: distribution([0, 0, 2]) })).toEqual([
    "videoOverlayP95=2",
  ]);
});
