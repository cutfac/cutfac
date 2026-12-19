export interface OnsetOptions {
  readonly threshold: number;
  readonly silenceSamples: number;
}

export function detectOnsets(
  samples: Float64Array,
  options: OnsetOptions = { threshold: 0.05, silenceSamples: 2400 },
): number[] {
  const onsets: number[] = [];
  let quiet = options.silenceSamples;

  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i] ?? 0) >= options.threshold) {
      if (quiet >= options.silenceSamples) onsets.push(i);

      quiet = 0;
    } else quiet++;
  }

  return onsets;
}

export function rms(samples: Float64Array, from = 0, to = samples.length): number {
  const start = Math.max(0, from);
  const end = Math.min(samples.length, to);

  if (end <= start) return 0;

  let sum = 0;

  for (let i = start; i < end; i++) {
    const v = samples[i] ?? 0;

    sum += v * v;
  }

  return Math.sqrt(sum / (end - start));
}

export function rmsRatioDb(previewRms: number, exportRms: number): number {
  return previewRms <= 0 || exportRms <= 0 ? Number.NaN : 20 * Math.log10(previewRms / exportRms);
}

function decimate(samples: Float64Array, factor: number) {
  if (factor <= 1) return samples;

  const length = Math.floor(samples.length / factor);
  const out = new Float64Array(length);

  for (let i = 0; i < length; i++) {
    let sum = 0;

    for (let j = 0; j < factor; j++) sum += samples[i * factor + j] ?? 0;

    out[i] = sum / factor;
  }

  return out;
}

function energyAt(samples: Float64Array, start: number, length: number) {
  let sum = 0;

  for (let i = 0; i < length; i++) {
    const v = samples[start + i] ?? 0;

    sum += v * v;
  }

  return sum;
}

function normalizedLag(
  a: Float64Array,
  b: Float64Array,
  windowStart: number,
  windowLength: number,
  lag: number,
  energyB: number,
) {
  let dot = 0;
  let energyA = 0;

  for (let i = 0; i < windowLength; i++) {
    const va = a[windowStart + lag + i] ?? 0;
    const vb = b[windowStart + i] ?? 0;

    dot += va * vb;
    energyA += va * va;
  }

  return energyA <= 0 || energyB <= 0 ? 0 : dot / Math.sqrt(energyA * energyB);
}

export interface LagResult {
  readonly lagSamples: number;
  readonly lagMs: number;
  readonly correlation: number;
}

/** Lag of `preview` relative to `exported`: preview[lag + i] aligns with exported[i]. */
export function bestLag(
  preview: Float64Array,
  exported: Float64Array,
  sampleRate: number,
  options: { readonly maxLagSeconds?: number; readonly windowSeconds?: number } = {},
): LagResult {
  const minLength = Math.min(preview.length, exported.length);

  if (minLength === 0) return { lagSamples: 0, lagMs: 0, correlation: 0 };

  const targetWindow = Math.min(
    Math.floor((options.windowSeconds ?? 2) * sampleRate),
    Math.floor(minLength / 2),
  );

  const maxLag = Math.min(
    Math.floor((options.maxLagSeconds ?? 0.5) * sampleRate),
    Math.floor((minLength - targetWindow) / 2),
  );

  if (targetWindow < 8 || maxLag < 0) return { lagSamples: 0, lagMs: 0, correlation: 0 };

  const windowStart = maxLag;
  const factor = Math.max(1, Math.floor(sampleRate / 3000));
  const a = decimate(preview, factor);
  const b = decimate(exported, factor);
  const coarseWindow = Math.floor(targetWindow / factor);
  const coarseStart = Math.floor(windowStart / factor);
  const coarseMax = Math.floor(maxLag / factor);

  if (coarseWindow < 4) {
    const energy = energyAt(exported, windowStart, targetWindow);

    return {
      lagSamples: 0,
      lagMs: 0,
      correlation: normalizedLag(preview, exported, windowStart, targetWindow, 0, energy),
    };
  }

  const coarseEnergyB = energyAt(b, coarseStart, coarseWindow);
  const coarseLags: Array<{ lag: number; corr: number }> = [];

  for (let step = 0; step <= coarseMax; step++) {
    for (const lag of step === 0 ? [0] : [step, -step])
      coarseLags.push({
        lag,
        corr: normalizedLag(a, b, coarseStart, coarseWindow, lag, coarseEnergyB),
      });
  }

  const maxCorr = Math.max(...coarseLags.map((entry) => entry.corr));

  // Periodic sources (pure tones) tie at multiples of the period: prefer the smallest |lag|.
  const chosen = coarseLags
    .filter((entry) => entry.corr >= maxCorr - 0.01)
    .toSorted((left, right) => Math.abs(left.lag) - Math.abs(right.lag))[0];

  const center = (chosen?.lag ?? 0) * factor;
  const fullEnergyB = energyAt(exported, windowStart, targetWindow);
  const refined: Array<{ lag: number; corr: number }> = [];

  for (let delta = -factor - 2; delta <= factor + 2; delta++) {
    const lag = center + delta;

    if (Math.abs(lag) > maxLag) continue;

    refined.push({
      lag,
      corr: normalizedLag(preview, exported, windowStart, targetWindow, lag, fullEnergyB),
    });
  }

  const refinedMax = Math.max(...refined.map((entry) => entry.corr));

  const pick = refined
    .filter((entry) => entry.corr >= refinedMax - 0.005)
    .toSorted((left, right) => Math.abs(left.lag) - Math.abs(right.lag))[0] ?? {
    lag: center,
    corr: refinedMax,
  };

  return {
    lagSamples: pick.lag,
    lagMs: (pick.lag / sampleRate) * 1000,
    correlation: pick.corr,
  };
}
