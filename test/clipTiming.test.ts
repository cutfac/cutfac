import { expect, test } from "bun:test";

import { Effect, Option } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { createItem } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const video: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

video(
  "a clip speed change invalidates prior pictures and moves picture and sound together",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Marker" });
      const src = "ticks.mp4";
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=160x90:r=30:d=4",
        "-f",
        "lavfi",
        "-i",
        "sine=f=440:r=48000:d=0.38",
        "-vf",
        "drawbox=color=white:t=fill:enable='eq(n,30)+eq(n,90)'",
        "-af",
        "adelay=1000:all=1,apad=whole_dur=4",
        "-c:v",
        "libx264",
        "-bf",
        "0",
        "-c:a",
        "aac",
        yield* ws.abs(item.dir + "/" + src),
      ]);

      const render = Effect.fnUntraced(function* (speed: number) {
        const film = defineVideo({
          version: 1,
          output: "Output.mp4",
          width: 160,
          height: 90,
          fps: { num: 30, den: 1 },
          scenes: [
            { id: "tick", frames: 60, background: "#000000", video: { src, speed }, layers: [] },
          ],
        });

        const before = yield* liveComposition(item);
        yield* saveFilm(item, film, Option.getOrUndefined(Option.map(before, (d) => d.revision)));
        const doc = Option.getOrThrow(yield* liveComposition(item));
        const plan = yield* exportPlan(item, doc.revision);
        const result = yield* exportComposition(item, plan, () => Effect.void);

        return yield* ws.abs(result.output);
      });

      yield* render(1);
      const file = yield* render(2);
      const pixels = yield* ws.abs("picture.raw");
      const sound = yield* ws.abs("voice.raw");
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-i",
        file,
        "-map",
        "0:v",
        "-vf",
        "scale=1:1",
        "-pix_fmt",
        "gray",
        "-f",
        "rawvideo",
        pixels,
        "-map",
        "0:a",
        "-ac",
        "1",
        "-f",
        "s16le",
        sound,
      ]);

      const flashes = [...(yield* ws.peekBytes(pixels, 61))].flatMap((value, i) =>
        value > 180 ? [i] : [],
      );

      expect(flashes).toEqual([15, 45]);
      const raw = yield* ws.peekBytes(sound, 192000);
      const pcm = new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2);

      const containsTone = (at: number) =>
        pcm.subarray(48 * at, 48 * (at + 40)).some((v) => Math.abs(v) > 1000);

      expect([containsTone(320), containsTone(570), containsTone(1100)]).toEqual([
        false,
        true,
        false,
      ]);
    }),
  15000,
);
