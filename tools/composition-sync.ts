import { Effect, FileSystem, Stream } from "effect";

import { frameAt, sampleAt, secondsAt, type FrameRate } from "../src/core/compositionTime.ts";
import { ffmpeg } from "../src/core/media.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";

export interface SyncSourceSpec {
  readonly width: number;
  readonly height: number;
  readonly fps: FrameRate;
  readonly seconds: number;
  readonly frames: number;
}

const BURST_SAMPLES = 960;

const BURST_FREQUENCY = 1000;

const BURST_AMPLITUDE = 16384;

const SILENCE_CHUNK = 9600;

const ONSET_THRESHOLD = 4000;

const SILENCE_FOR_ONSET = 4800;

const GRAY_SIZE = 32 * 32;

const FLASH_THRESHOLD = 100;

// Offsets beyond 0.5 s are not paired, so periodic markers can alias larger offsets.
const PAIR_WINDOW_SECONDS = 0.5;

function* pcmChunks(fps: FrameRate, frames: number, seconds: number) {
  const total = sampleAt(fps, frames);
  const zeros = new Uint8Array(SILENCE_CHUNK * 2);
  let cursor = 0;

  function* silence(from: number, to: number) {
    let left = to - from;

    while (left > 0) {
      const count = Math.min(left, SILENCE_CHUNK);
      yield zeros.subarray(0, count * 2);
      left -= count;
    }
  }

  for (let k = 0; k < seconds; k++) {
    const start = sampleAt(fps, frameAt(fps, k));

    if (start >= total) break;
    yield* silence(cursor, start);
    const count = Math.min(BURST_SAMPLES, total - start);
    const samples = new Int16Array(count);

    for (let i = 0; i < count; i++) {
      const phase = (2 * Math.PI * BURST_FREQUENCY * i) / 48000;
      samples[i] = Math.round(Math.sin(phase) * BURST_AMPLITUDE);
    }

    yield new Uint8Array(samples.buffer);
    cursor = start + count;
  }

  yield* silence(cursor, total);
}

export const generateSyncSource = Effect.fn("compositionSync.generate")(function* (
  destination: string,
  spec: SyncSourceSpec,
) {
  const { width, height, fps, seconds, frames } = spec;
  const rate = `${fps.num}/${fps.den}`;
  const perSecond = fps.num / fps.den;

  const enable = Number.isInteger(perSecond)
    ? `eq(mod(n,${perSecond}),0)`
    : Array.from({ length: seconds }, (_, k) => `eq(n,${frameAt(fps, k)})`).join("+");

  const filter = `drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='${enable}'`;

  yield* runChecked(
    "ffmpeg",
    [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=c=black:s=${width}x${height}:r=${rate}:d=${seconds + 1}`,
      "-f",
      "s16le",
      "-ar",
      "48000",
      "-ac",
      "1",
      "-i",
      "pipe:0",
      "-vf",
      filter,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-frames:v",
      String(frames),
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-r",
      rate,
      "-g",
      "30",
      "-bf",
      "0",
      "-video_track_timescale",
      String(fps.num),
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "1",
      "-movflags",
      "+faststart",
      destination,
    ],
    { stdin: Stream.fromIterable(pcmChunks(fps, frames, seconds)) },
  );
});

export interface SyncAnalysis {
  readonly pairs: number;
  readonly avMissing: number;
  readonly maxAvMs: number;
  readonly maxAvFrames: number;
  readonly framesOk: boolean;
}

export const analyzeOutput = Effect.fn("compositionSync.analyze")(function* (
  output: string,
  scratchDir: string,
  fps: FrameRate,
  expectedFrames: number,
) {
  const ws = yield* Workspace;
  const fs = yield* FileSystem.FileSystem;
  const grayRel = `${scratchDir}/.sync-gray.raw`;
  const pcmRel = `${scratchDir}/.sync-pcm.raw`;
  const grayAbs = yield* ws.abs(grayRel);
  const pcmAbs = yield* ws.abs(pcmRel);
  const cleanup = Effect.ignore(Effect.all([ws.remove(grayRel), ws.remove(pcmRel)]));

  return yield* Effect.gen(function* () {
    yield* ffmpeg([
      "-i",
      output,
      "-map",
      "0:v:0",
      "-vf",
      `scale=32:32,format=gray`,
      "-f",
      "rawvideo",
      grayAbs,
    ]);
    const gray = yield* fs.readFile(grayAbs);
    const decodedFrames = Math.floor(gray.length / GRAY_SIZE);
    const flashes: number[] = [];

    for (let frame = 0; frame < decodedFrames; frame++) {
      let sum = 0;
      const base = frame * GRAY_SIZE;

      for (let j = 0; j < GRAY_SIZE; j++) sum += gray[base + j] ?? 0;

      if (sum / GRAY_SIZE > FLASH_THRESHOLD) flashes.push(frame);
    }

    yield* ffmpeg([
      "-i",
      output,
      "-map",
      "0:a:0",
      "-ac",
      "1",
      "-ar",
      "48000",
      "-f",
      "s16le",
      pcmAbs,
    ]);
    const pcm = yield* fs.readFile(pcmAbs);
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const samples = Math.floor(pcm.byteLength / 2);
    const onsets: number[] = [];
    let quiet = SILENCE_FOR_ONSET;

    for (let i = 0; i < samples; i++) {
      if (Math.abs(view.getInt16(i * 2, true)) >= ONSET_THRESHOLD) {
        if (quiet >= SILENCE_FOR_ONSET) onsets.push(i);
        quiet = 0;
      } else quiet++;
    }

    const counted = yield* runChecked("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-count_frames",
      "-show_entries",
      "stream=nb_read_frames",
      "-of",
      "default=nokey=1:noprint_wrappers=1",
      output,
    ]);

    const probed = Number(counted.trim());
    const framesOk = decodedFrames === expectedFrames && probed === expectedFrames;
    let maxAvMs = 0;
    let pairs = 0;
    let avMissing = 0;

    for (const frame of flashes) {
      const video = secondsAt(fps, frame);
      let best = Infinity;

      for (const onset of onsets) {
        const diff = Math.abs(onset / 48000 - video);

        if (diff < best) best = diff;
      }

      if (best <= PAIR_WINDOW_SECONDS) {
        maxAvMs = Math.max(maxAvMs, best * 1000);
        pairs++;
      } else avMissing++;
    }

    for (const onset of onsets) {
      const audio = onset / 48000;
      let best = Infinity;

      for (const frame of flashes) {
        const diff = Math.abs(audio - secondsAt(fps, frame));

        if (diff < best) best = diff;
      }

      if (best > PAIR_WINDOW_SECONDS) avMissing++;
    }

    const frameMs = (1000 * fps.den) / fps.num;

    return {
      pairs,
      avMissing,
      maxAvMs,
      maxAvFrames: maxAvMs / frameMs,
      framesOk,
    };
  }).pipe(Effect.ensuring(cleanup));
});
