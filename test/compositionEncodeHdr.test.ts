import { expect } from "bun:test";

import { Effect } from "effect";

import { hdrToSdr } from "../src/core/hdrLut.ts";
import { createItem } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { cut, live, publish } from "./compositionTimingSupport.ts";

const patch = (value: number) => Math.round(value * 255);

live(
  "an HLG source exports patches at the SDR levels hdrToSdr predicts",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "HLG encode" });
      const ws = yield* Workspace;
      const src = "hlg.mp4";
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=64x64:r=30:d=0.2",
        "-vf",
        "format=yuv420p10le,geq=lum='if(lt(X,32),502,940)':cb=512:cr=512,setparams=range=limited:colorspace=bt2020nc:color_primaries=bt2020:color_trc=arib-std-b67",
        "-c:v",
        "libx265",
        "-preset",
        "ultrafast",
        "-x265-params",
        "log-level=error",
        "-pix_fmt",
        "yuv420p10le",
        "-tag:v",
        "hvc1",
        yield* ws.abs(`${item.dir}/${src}`),
      ]);

      const film = {
        ...cut([]),
        width: 64,
        height: 64,
        scenes: [{ id: "hlg", frames: 4, background: "#000000", video: { src }, layers: [] }],
      };

      const result = yield* publish(item, film);
      const file = yield* ws.abs("hlg.raw");
      yield* runChecked("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-i",
        yield* ws.abs(result.output),
        "-vf",
        "select='eq(n,2)',scale=in_color_matrix=bt709:in_range=tv:flags=full_chroma_int+accurate_rnd,format=rgb24",
        "-fps_mode",
        "passthrough",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        file,
      ]);

      const pixels = yield* ws.peekBytes(file, 64 * 64 * 3);

      const at = (x: number, y: number) => {
        const index = (y * 64 + x) * 3;

        return [pixels[index] ?? 0, pixels[index + 1] ?? 0, pixels[index + 2] ?? 0] as const;
      };

      const gray = at(16, 32);
      const white = at(48, 32);
      const grayExpected = patch(hdrToSdr("hlg", [0.5, 0.5, 0.5])[0]);
      const whiteExpected = patch(hdrToSdr("hlg", [1, 1, 1])[0]);

      for (const channel of gray) expect(Math.abs(channel - grayExpected)).toBeLessThan(8);

      for (const channel of white) expect(Math.abs(channel - whiteExpected)).toBeLessThan(8);
    }),
  15000,
);
