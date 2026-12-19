export interface Distribution {
  readonly count: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
}

export function distribution(values: ReadonlyArray<number>): Distribution {
  if (values.length === 0) return { count: 0, p50: Number.NaN, p95: Number.NaN, max: Number.NaN };

  const sorted = values.map(Math.abs).toSorted((a, b) => a - b);

  const at = (percent: number) =>
    sorted[
      Math.min(sorted.length - 1, Math.max(0, Math.ceil((percent / 100) * sorted.length) - 1))
    ] ?? 0;

  return { count: sorted.length, p50: at(50), p95: at(95), max: sorted.at(-1) ?? 0 };
}

export interface PlaybackSampleLike {
  readonly t: number;
  readonly clock: number;
  readonly source: number | null;
  readonly overlay: number | null;
  readonly flash: boolean;
  readonly overlayFlash: boolean;
}

export interface PlaybackSpec {
  readonly filmFrames: number;
  readonly fpsNum: number;
  readonly fpsDen: number;
  readonly expectedSource: (clockSeconds: number) => number | null;
  readonly filmFrameOfSource: (source: number, clockSeconds: number) => number | null;
  readonly unwrapOverlay?: (raw: number, clockFrame: number) => number | null;
}

export interface PlaybackAnalysis {
  readonly expectedFrames: number;
  readonly shownFrames: number;
  readonly droppedFrames: number;
  readonly repeatedFrames: number;
  readonly sourceSamples: number;
  readonly sourceMismatches: number;
  readonly sourceOffset: Distribution;
  readonly videoOverlay: Distribution;
  readonly videoClock: Distribution;
  readonly flashTimes: number[];
  readonly overlayFlashTimes: number[];
}

export function analyzePlayback(
  samples: ReadonlyArray<PlaybackSampleLike>,
  spec: PlaybackSpec,
): PlaybackAnalysis {
  const frameAt = (clock: number) =>
    Math.min(
      Math.max(0, spec.filmFrames - 1),
      Math.floor((clock * spec.fpsNum) / spec.fpsDen + 1e-4),
    );

  const clockFrames = new Set<number>();
  const sourceOffsets: number[] = [];
  const overlayOffsets: number[] = [];
  const clockOffsets: number[] = [];
  const flashTimes: number[] = [];
  const overlayFlashTimes: number[] = [];
  let previousFlash = false;
  let previousOverlayFlash = false;
  let sourceSamples = 0;
  let sourceMismatches = 0;
  let maxClockFrame = 0;
  const firstObserved = new Map<number, number>();

  for (const sample of samples) {
    const clockFrame = frameAt(sample.clock);
    const source = sample.flash ? null : sample.source;
    const expected = spec.expectedSource(sample.clock);

    clockFrames.add(clockFrame);
    maxClockFrame = Math.max(maxClockFrame, clockFrame);

    if (source !== null) {
      sourceSamples++;

      if (expected !== null) {
        sourceMismatches += source === expected ? 0 : 1;
        sourceOffsets.push(source - expected);
      }
    }

    const overlayFrame =
      sample.overlay !== null && spec.unwrapOverlay !== undefined
        ? spec.unwrapOverlay(sample.overlay, clockFrame)
        : null;

    const videoFrame = source !== null ? spec.filmFrameOfSource(source, sample.clock) : null;

    if (videoFrame !== null && overlayFrame !== null)
      overlayOffsets.push(videoFrame - overlayFrame);

    if (videoFrame !== null) clockOffsets.push(videoFrame - clockFrame);

    const observed = overlayFrame ?? videoFrame;

    if (
      observed !== null &&
      !firstObserved.has(clockFrame) &&
      !sample.flash &&
      !sample.overlayFlash
    )
      firstObserved.set(clockFrame, observed);

    if (sample.flash && !previousFlash) flashTimes.push(sample.t);

    if (sample.overlayFlash && !previousOverlayFlash) overlayFlashTimes.push(sample.t);

    previousFlash = sample.flash;
    previousOverlayFlash = sample.overlayFlash;
  }

  let repeatedFrames = 0;
  let previousObserved: number | undefined;
  const frames = [...firstObserved.keys()].toSorted((a, b) => a - b);

  for (const frame of frames) {
    const observed = firstObserved.get(frame);

    if (previousObserved !== undefined && observed !== undefined && observed === previousObserved)
      repeatedFrames++;

    if (observed !== undefined) previousObserved = observed;
  }

  let droppedFrames = 0;

  for (let frame = 0; frame <= maxClockFrame; frame++) {
    if (!clockFrames.has(frame)) droppedFrames++;
  }

  return {
    expectedFrames: maxClockFrame + 1,
    shownFrames: clockFrames.size,
    droppedFrames,
    repeatedFrames,
    sourceSamples,
    sourceMismatches,
    sourceOffset: distribution(sourceOffsets),
    videoOverlay: distribution(overlayOffsets),
    videoClock: distribution(clockOffsets),
    flashTimes,
    overlayFlashTimes,
  };
}
