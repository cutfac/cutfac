import { Effect, FileSystem, Path } from "effect";

import { sampleAt, timeline } from "../src/core/composition.ts";
import { ffmpeg } from "../src/core/media.ts";
import type { PlaybackResult } from "./render-parity-browser.ts";
import type { ParityCase } from "./render-parity-cases.ts";
import { bestLag, detectOnsets, rms, rmsRatioDb } from "./render-parity-metrics.ts";
import { formatNumber, median } from "./render-parity-report.ts";

const readBytes = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFile(file));

const decodeAudio = Effect.fnUntraced(function* (input: string, rawOut: string) {
  yield* ffmpeg(["-i", input, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "s16le", rawOut]);

  const bytes = yield* readBytes(rawOut);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.floor(bytes.byteLength / 2);
  const samples = new Float64Array(count);

  for (let index = 0; index < count; index++)
    samples[index] = view.getInt16(index * 2, true) / 32768;

  return samples;
});

export const analyzeAudioFile = Effect.fnUntraced(function* (
  spec: ParityCase,
  exportAbs: string,
  result: PlaybackResult,
  rawDir: string,
  flashTimes: ReadonlyArray<number>,
  problems: string[],
) {
  const path = yield* Path.Path;
  const preview = yield* decodeAudio(result.wav, path.join(rawDir, `${spec.name}-preview.wav.raw`));

  const exported = yield* decodeAudio(
    exportAbs,
    path.join(rawDir, `${spec.name}-export-audio.raw`),
  );

  const lag = bestLag(preview, exported, 48000, { maxLagSeconds: 0.25, windowSeconds: 2 });

  const sceneDb = timeline(spec.film)
    .map((shot) => {
      const from = Number(sampleAt(spec.film.fps, shot.from));
      const until = Number(sampleAt(spec.film.fps, shot.until));

      const ratio = rmsRatioDb(
        rms(preview, from + lag.lagSamples, until + lag.lagSamples),
        rms(exported, from, until),
      );

      return `${shot.scene.id}=${formatNumber(ratio, 2)}`;
    })
    .join("|");

  let bursts: number | null = null;
  let flashes: number | null = null;
  let avPairs: number | null = null;
  let avOffsetMs: number | null = null;
  let avOffsetMaxAbsMs: number | null = null;
  let avOffsetFrames: number | null = null;

  if (spec.overlayModulus !== undefined) {
    const onsets = detectOnsets(preview, { threshold: 0.05, silenceSamples: 2400 });
    const offsets: number[] = [];

    for (const onset of onsets) {
      const time = result.audioStart + (onset / 48000) * 1000;
      let best: { gap: number; offset: number } | undefined;

      for (const flash of flashTimes) {
        const gap = Math.abs(time - flash);

        if (gap <= 500 && (best === undefined || gap < best.gap))
          best = { gap, offset: time - flash };
      }

      if (best !== undefined) offsets.push(best.offset);
    }

    const frameMs = (1000 * spec.film.fps.den) / spec.film.fps.num;
    const maxAbs = offsets.length === 0 ? 0 : Math.max(...offsets.map(Math.abs));

    bursts = onsets.length;
    flashes = flashTimes.length;
    avPairs = offsets.length;
    avOffsetMs = median(offsets);
    avOffsetMaxAbsMs = offsets.length === 0 ? Number.NaN : maxAbs;
    avOffsetFrames = offsets.length === 0 ? Number.NaN : maxAbs / frameMs;

    if (offsets.length === 0) problems.push("no-av-pairs");
    else if (maxAbs >= frameMs) problems.push(`avOffset=${formatNumber(maxAbs, 1)}ms`);
  }

  return {
    audioStartMs: result.audioStart,
    captureDurationS: preview.length / 48000,
    exportDurationS: exported.length / 48000,
    lagMs: lag.lagMs,
    lagSamples: lag.lagSamples,
    correlation: lag.correlation,
    overallDb: rmsRatioDb(rms(preview), rms(exported)),
    sceneDb,
    bursts,
    flashes,
    avPairs,
    avOffsetMs,
    avOffsetMaxAbsMs,
    avOffsetFrames,
  };
});
