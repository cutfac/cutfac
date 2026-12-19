import { expect } from "bun:test";

import { Effect, Stream } from "effect";

import { createItem } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { cut, live, loud, publish } from "./compositionTimingSupport.ts";

live(
  "a trimmed AAC track keeps both its leading silence and a short mid-clip gap",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Audio offset" });
      const ws = yield* Workspace;
      const src = "delayed.mp4";
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=green:s=160x90:r=30:d=2",
        "-itsoffset",
        "0.5",
        "-f",
        "lavfi",
        "-i",
        "sine=f=440:r=48000:d=1",
        "-af",
        "aselect='not(between(n,24,26))'",
        "-map",
        "0:v",
        "-map",
        "1:a",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-bf",
        "0",
        yield* ws.abs(`${item.dir}/${src}`),
      ]);

      const film = {
        ...cut([]),
        scenes: [{ id: "clip", frames: 60, background: "#000000", video: { src }, layers: [] }],
      };

      const range = yield* publish(item, film, { from: 6, until: 36 });
      const file = yield* ws.abs("sound.raw");
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-i",
        yield* ws.abs(range.output),
        "-vn",
        "-ac",
        "1",
        "-f",
        "s16le",
        file,
      ]);
      const bytes = yield* ws.peekBytes(file, 96000);

      const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
      const first = pcm.findIndex(loud);

      expect(Math.abs(first - 14400)).toBeLessThan(100);
      expect(pcm.subarray(830 * 48, 855 * 48).some(loud)).toBeFalse();
      expect(pcm.subarray(917 * 48, 930 * 48).some(loud)).toBeTrue();
    }),
  15000,
);

live(
  "an export keeps the audio in the first AAC frame and the 48 kHz timeline of a clip",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "First audio frame" });
      const ws = yield* Workspace;
      const samples = new Int16Array(48000 * 2);

      for (const start of [0, 48000]) {
        for (let i = 0; i < 960; i++) {
          samples[start + i] = Math.round(Math.sin((2 * Math.PI * 1000 * i) / 48000) * 16384);
        }
      }

      const samples441 = new Int16Array(44100 * 2);

      for (const start of [882, 44100]) {
        for (let i = 0; i < 882; i++) {
          samples441[start + i] = Math.round(Math.sin((2 * Math.PI * 1000 * i) / 44100) * 16384);
        }
      }

      const generate = Effect.fnUntraced(function* (src: string, rate: number, pcm: Int16Array) {
        yield* runChecked(
          "ffmpeg",
          [
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=160x90:r=60:d=2",
            "-f",
            "s16le",
            "-ar",
            String(rate),
            "-ac",
            "1",
            "-i",
            "pipe:0",
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-frames:v",
            "120",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-r",
            "60",
            "-g",
            "30",
            "-bf",
            "0",
            "-video_track_timescale",
            "60",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-ar",
            String(rate),
            "-ac",
            "1",
            "-movflags",
            "+faststart",
            yield* ws.abs(`${item.dir}/${src}`),
          ],
          { stdin: Stream.fromIterable([new Uint8Array(pcm.buffer)]) },
        );
      });

      yield* generate("burst.mp4", 48000, samples);
      yield* generate("burst441.mp4", 44100, samples441);

      const pcmOf = Effect.fnUntraced(function* (src: string, from: number, until: number) {
        const film = {
          ...cut([]),
          fps: { num: 60, den: 1 },
          scenes: [{ id: "clip", frames: 120, background: "#000000", video: { src }, layers: [] }],
        };

        const clip = yield* publish(item, film, { from, until });
        const file = yield* ws.abs("sound.raw");
        yield* runChecked("ffmpeg", [
          "-y",
          "-v",
          "error",
          "-i",
          yield* ws.abs(clip.output),
          "-vn",
          "-ac",
          "1",
          "-f",
          "s16le",
          file,
        ]);
        const bytes = yield* ws.peekBytes(file, 48000 * 2 * 2);

        return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
      });

      const fromStart = yield* pcmOf("burst.mp4", 0, 90);
      const head = fromStart.findIndex(loud);
      const later = fromStart.findIndex((value, index) => index > 9600 && loud(value));

      expect(head).toBeGreaterThanOrEqual(0);
      expect(head).toBeLessThan(100);
      expect(Math.abs(later - 48000)).toBeLessThan(100);

      const fromFrame = yield* pcmOf("burst.mp4", 1, 61);
      const insideFrame = fromFrame.findIndex(loud);

      expect(insideFrame).toBeGreaterThanOrEqual(0);
      expect(insideFrame).toBeLessThan(100);

      const from441 = yield* pcmOf("burst441.mp4", 1, 61);
      const head441 = from441.findIndex(loud);
      const later441 = from441.findIndex((value, index) => index > 9600 && loud(value));

      expect(Math.abs(head441 - 160)).toBeLessThan(10);
      expect(Math.abs(later441 - 47200)).toBeLessThan(10);
    }),
  15000,
);

const pcm = Effect.fnUntraced(function* (input: string, file: string, channels: number) {
  const ws = yield* Workspace;
  const raw = yield* ws.abs(file);
  yield* runChecked("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-i",
    input,
    "-vn",
    "-ar",
    "48000",
    "-ac",
    String(channels),
    "-f",
    "f32le",
    raw,
  ]);
  const bytes = yield* ws.peekBytes(raw, 48000 * 4 * 4);

  return new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 4));
});

const levelDb = (samples: Float32Array, channels: number, channel: number) => {
  const first = 12000;
  const last = 36000;
  let sum = 0;

  for (let i = first; i < last; i++) {
    const value = samples[i * channels + channel] ?? 0;

    sum += value * value;
  }

  return 10 * Math.log10(sum / (last - first));
};

live(
  "a mono source exports at unity on both stereo channels and a stereo source keeps its channels",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Channel levels" });
      const ws = yield* Workspace;

      const generate = Effect.fnUntraced(function* (src: string, audio: string, channels: number) {
        yield* runChecked("ffmpeg", [
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          "color=c=black:s=160x90:r=30:d=1",
          "-f",
          "lavfi",
          "-i",
          audio,
          "-map",
          "0:v:0",
          "-map",
          "1:a:0",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          "-r",
          "30",
          "-bf",
          "0",
          "-c:a",
          "aac",
          "-b:a",
          "192k",
          "-ar",
          "48000",
          "-ac",
          String(channels),
          "-t",
          "1",
          "-movflags",
          "+faststart",
          yield* ws.abs(`${item.dir}/${src}`),
        ]);
      });

      yield* generate("mono.mp4", "sine=f=440:r=48000:d=1", 1);
      yield* generate(
        "stereo.mp4",
        "aevalsrc=0.4*sin(2*PI*440*t)|0.2*sin(2*PI*660*t):s=48000:d=1",
        2,
      );

      const exportOf = Effect.fnUntraced(function* (src: string, file: string) {
        const film = {
          ...cut([]),
          scenes: [{ id: "clip", frames: 24, background: "#000000", video: { src }, layers: [] }],
        };

        const clip = yield* publish(item, film);

        return yield* pcm(yield* ws.abs(clip.output), file, 2);
      });

      const monoSource = yield* pcm(yield* ws.abs(`${item.dir}/mono.mp4`), "mono-src.raw", 1);
      const monoExport = yield* exportOf("mono.mp4", "mono-out.raw");
      const monoDb = levelDb(monoSource, 1, 0);

      expect(Math.abs(levelDb(monoExport, 2, 0) - monoDb)).toBeLessThan(0.2);
      expect(Math.abs(levelDb(monoExport, 2, 1) - monoDb)).toBeLessThan(0.2);

      const stereoSource = yield* pcm(yield* ws.abs(`${item.dir}/stereo.mp4`), "stereo-src.raw", 2);
      const stereoExport = yield* exportOf("stereo.mp4", "stereo-out.raw");

      expect(Math.abs(levelDb(stereoExport, 2, 0) - levelDb(stereoSource, 2, 0))).toBeLessThan(0.2);
      expect(Math.abs(levelDb(stereoExport, 2, 1) - levelDb(stereoSource, 2, 1))).toBeLessThan(0.2);
      expect(Math.abs(levelDb(stereoExport, 2, 0) - levelDb(stereoExport, 2, 1))).toBeGreaterThan(
        4,
      );
    }),
  15000,
);
