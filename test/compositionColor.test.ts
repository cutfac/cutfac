import { expect } from "bun:test";

import { Effect } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { createItem } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { cut, live, publish } from "./compositionTimingSupport.ts";

live(
  "white stays white across a full-range video between two graphic scenes",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Consistent SDR" });
      const ws = yield* Workspace;
      const src = "camera.mp4";
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=white:s=160x90:r=30:d=1",
        "-vf",
        "scale=out_range=pc,format=yuvj420p",
        "-color_range",
        "pc",
        "-colorspace",
        "bt470bg",
        "-c:v",
        "libx264",
        yield* ws.abs(`${item.dir}/${src}`),
      ]);
      const white = { frames: 6, background: "#ffffff", layers: [] };

      const story = defineVideo({
        ...cut([]),
        scenes: [
          { ...white, id: "first" },
          { ...white, id: "footage", video: { src } },
          { ...white, id: "last" },
        ],
      });

      const result = yield* publish(item, story);
      const file = yield* ws.abs("white.raw");
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-i",
        yield* ws.abs(result.output),
        "-an",
        "-vf",
        "scale=2:2,format=rgb24",
        "-fps_mode",
        "passthrough",
        "-f",
        "rawvideo",
        file,
      ]);
      const pixels = yield* ws.peekBytes(file, 18 * 12);
      expect(pixels.length).toBe(18 * 12);
      expect(Math.min(...pixels)).toBeGreaterThan(248);

      const tags = yield* runChecked("ffprobe", [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=color_range,color_space,color_primaries,color_transfer",
        "-of",
        "default=nw=1",
        yield* ws.abs(result.output),
      ]);

      expect(tags.trim().split("\n").toSorted()).toEqual([
        "color_primaries=bt709",
        "color_range=tv",
        "color_space=bt709",
        "color_transfer=bt709",
      ]);
    }),
  15000,
);
