import { expect } from "bun:test";

import { Effect } from "effect";

import { createItem } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { cut, live, publish } from "./compositionTimingSupport.ts";

live(
  "an in-point between source timestamps samples the same picture as uninterrupted playback",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Off grid" });
      const ws = yield* Workspace;
      const src = "irregular.mp4";
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=160x90:r=30:d=6",
        "-vf",
        "drawbox=color=white:t=fill:enable='eq(n,89)',settb=1/30000,setpts=PTS+gte(N\\,65)*700",
        "-fps_mode",
        "vfr",
        "-enc_time_base",
        "1/30000",
        "-c:v",
        "libx264",
        "-g",
        "180",
        "-sc_threshold",
        "0",
        "-bf",
        "0",
        yield* ws.abs(`${item.dir}/${src}`),
      ]);

      const film = {
        ...cut([]),
        scenes: [
          { id: "clip", frames: 90, background: "#000000", video: { src, offset: 90 }, layers: [] },
        ],
      };

      const clip = yield* publish(item, film, { from: 0, until: 3 });
      const file = yield* ws.abs("picture.raw");
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-i",
        yield* ws.abs(clip.output),
        "-vf",
        "scale=1:1",
        "-pix_fmt",
        "gray",
        "-f",
        "rawvideo",
        file,
      ]);
      const pixels = yield* ws.peekBytes(file, 3);
      expect(pixels[0]).toBeGreaterThan(225);
      expect(pixels[1]).toBeLessThan(25);
    }),
  15000,
);

live(
  "mixed-rate cuts keep half-frame ties and hold the last picture while longer audio plays",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Cadence" });
      const ws = yield* Workspace;
      const src = "24fps.mp4";
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=160x90:r=24:d=4",
        "-f",
        "lavfi",
        "-i",
        "sine=f=500:r=48000:d=9",
        "-vf",
        "drawbox=color=white:t=fill:enable='eq(n,71)+eq(n,95)'",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        yield* ws.abs(`${item.dir}/${src}`),
      ]);

      const film = {
        ...cut([]),
        fps: { num: 60, den: 1 },
        scenes: [{ id: "clip", frames: 540, background: "#000000", video: { src }, layers: [] }],
      };

      const levels = Effect.fnUntraced(function* (from: number) {
        const clip = yield* publish(item, film, { from, until: from + 3 });
        const file = yield* ws.abs("signal.raw");
        yield* runChecked("ffmpeg", [
          "-y",
          "-v",
          "error",
          "-i",
          yield* ws.abs(clip.output),
          "-vf",
          "scale=1:1",
          "-pix_fmt",
          "gray",
          "-f",
          "rawvideo",
          file,
        ]);

        return [...(yield* ws.peekBytes(file, 3))].map((y) => y > 180);
      });

      const cutIn = yield* levels(177);
      expect(cutIn).toEqual([false, true, true]);
      expect(yield* levels(354)).toEqual([true, true, true]);
    }),
  15000,
);
