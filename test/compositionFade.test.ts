import { expect } from "bun:test";

import { Effect } from "effect";

import { createItem } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { cut, live, publish } from "./compositionTimingSupport.ts";

live(
  "a fade scales the clipped RGB of out-of-gamut YUV",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Fade gamut" });
      const ws = yield* Workspace;
      const src = "superwhite.mp4";
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=160x90:r=30:d=1",
        "-vf",
        "format=yuv420p,geq=lum=250:cb=128:cr=128,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709",
        "-c:v",
        "libx264",
        "-bf",
        "0",
        yield* ws.abs(`${item.dir}/${src}`),
      ]);

      const film = {
        ...cut([]),
        scenes: [
          {
            id: "clip",
            frames: 30,
            background: "#000000",
            video: { src },
            fadeIn: 15,
            layers: [],
          },
        ],
      };

      const clip = yield* publish(item, film);
      const file = yield* ws.abs("fade.raw");
      yield* runChecked("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-i",
        yield* ws.abs(clip.output),
        "-vf",
        "select='eq(n,14)+eq(n,29)',scale=in_color_matrix=bt709:in_range=tv:flags=full_chroma_int+accurate_rnd,format=rgb24",
        "-fps_mode",
        "passthrough",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        file,
      ]);
      const pixels = yield* ws.peekBytes(file, 160 * 90 * 3 * 2);

      const mean = (frame: number) => {
        let sum = 0;
        const start = frame * 160 * 90 * 3;

        for (let i = start; i < start + 160 * 90 * 3; i++) sum += pixels[i] ?? 0;

        return sum / (160 * 90 * 3);
      };

      expect(Math.abs(mean(0) / mean(1) - 14 / 15)).toBeLessThan(0.005);
    }),
  15000,
);
