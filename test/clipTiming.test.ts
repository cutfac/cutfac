import { expect, test } from "bun:test";

import { Effect, Option } from "effect";

import { ReplacementInfo } from "../src/core/clipCommands.ts";
import { LiveComposition, defineVideo } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { createItem } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { boardServer, decodedOf } from "./routeSupport.ts";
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

video(
  "direct edits open a raw video without touching it and reject an obsolete playhead",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Raw" });
      const src = item.dir + "/Phone.mp4";
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=160x90:rate=30:duration=3",
        "-c:v",
        "libx264",
        yield* ws.abs(src),
      ]);
      const before = yield* ws.digest(src);
      const { send, sendJson } = yield* boardServer();

      const base = yield* decodedOf(
        LiveComposition,
        yield* send("/api/item/composition/source?id=raw&media=Phone.mp4"),
      );

      const info = yield* decodedOf(
        ReplacementInfo,
        yield* send("/api/item/composition/replacement?id=raw&media=Phone.mp4"),
      );

      expect(info.duration).toBeCloseTo(3);
      expect(yield* ws.exists(item.dir + "/composition.json")).toBeFalse();

      const edit = {
        revision: base.revision,
        source: "Phone.mp4",
        command: { kind: "volume", range: { from: 15, until: 45 }, level: 0 },
      };

      const url = "/api/item/composition/command?id=raw";
      const muted = yield* decodedOf(LiveComposition, yield* sendJson("POST", url, edit));
      expect(muted.film.scenes.map((s) => [s.frames, s.video?.volume ?? 1])).toEqual([
        [15, 1],
        [30, 0],
        [45, 1],
      ]);
      expect(muted.changes).toEqual([{ from: 15, until: 45 }]);
      expect((yield* sendJson("POST", url, edit)).status).toBe(409);
      expect(
        (yield* sendJson("POST", url, {
          revision: base.revision,
          command: { kind: "split", at: 20 },
        })).status,
      ).toBe(409);
      expect(
        (yield* sendJson("POST", url, {
          revision: muted.revision,
          command: { kind: "delete", range: { from: 0, until: 90 } },
        })).status,
      ).toBe(400);
      expect(
        (yield* sendJson("POST", url, {
          revision: muted.revision,
          command: { kind: "replace", src: "../outside.mp4", range: { from: 1, until: 5 } },
        })).status,
      ).toBe(400);
      expect(
        (yield* sendJson("POST", url, {
          revision: muted.revision,
          command: { kind: "replace", src: "Phone.mp4", offset: 88, range: { from: 1, until: 5 } },
        })).status,
      ).toBe(400);
      expect(
        (yield* sendJson("POST", url, {
          revision: muted.revision,
          command: {
            kind: "replace",
            src: "Phone.mp4",
            stamp: "other",
            range: { from: 1, until: 5 },
          },
        })).status,
      ).toBe(409);
      expect(Option.getOrThrow(yield* liveComposition(item)).revision).toBe(muted.revision);
      expect(yield* ws.digest(src)).toBe(before);
      expect(yield* ws.exists(item.dir + "/" + base.film.output)).toBeFalse();
    }),
  15000,
);
