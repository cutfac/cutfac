import { expect, test } from "bun:test";

import { Deferred, Effect, Fiber, Layer, Option } from "effect";

import {
  changedRanges,
  COMPOSITION_COMMAND,
  defineVideo,
  type Composition,
  type FrameRange,
  type Visual,
} from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { materialize, CACHE } from "../src/core/compositionScheduler.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { createItem, getItem, type Item } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { makeRenders } from "../src/core/render.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const loud = (x: number) => Math.abs(x) > 1000;

const caption = (from: number, text = "A"): Visual => ({
  kind: "text",
  id: "title",
  x: 80,
  y: 45,
  color: "#ffffff",
  size: 29,
  text,
  from,
  until: from + 90,
});

const cut = (layers: readonly Visual[], frames = 360) =>
  defineVideo({
    version: 1,
    output: "Master.mp4",
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    scenes: [{ id: "scene", frames, background: "#141a30", layers }],
  });

const publish = Effect.fnUntraced(function* (item: Item, film: Composition, range?: FrameRange) {
  const active = yield* getItem(item.id);
  const current = yield* liveComposition(active);
  yield* saveFilm(active, film, Option.getOrUndefined(Option.map(current, (c) => c.revision)));
  const doc = Option.getOrThrow(yield* liveComposition(active));
  const plan = yield* exportPlan(active, doc.revision, range);

  return yield* exportComposition(active, plan, () => Effect.void);
});

test("a shifted static caption changes only the two edges but a moving one also changes the overlap", () => {
  expect(changedRanges(cut([caption(90)]), cut([caption(105)]))).toEqual([
    { from: 90, until: 105 },
    { from: 180, until: 195 },
  ]);
  expect(
    changedRanges(cut([{ ...caption(90), toX: 42 }]), cut([{ ...caption(105), toX: 42 }])),
  ).toEqual([{ from: 90, until: 195 }]);
  expect(changedRanges(cut([caption(90)]), cut([caption(90, "B")]))).toEqual([
    { from: 90, until: 180 },
  ]);
});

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
  "editing a title in a long shot reuses the other chunks and one continuous soundtrack",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Local edits" });
      const ws = yield* Workspace;
      const src = "source.mp4";
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=160x90:r=30:d=12",
        "-f",
        "lavfi",
        "-i",
        "sine=f=1000:r=48000:d=12",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        yield* ws.abs(`${item.dir}/${src}`),
      ]);

      const film = (from: number, text: string) => ({
        ...cut([]),
        scenes: [
          {
            id: "scene",
            frames: 360,
            background: "#000000",
            layers: [caption(from, text)],
            video: { src },
          },
        ],
      });

      yield* publish(item, film(90, "A"));
      const changed = yield* publish(item, film(90, "B"));
      expect(changed.encoded).toBe(90);
      expect(changed.mixed).toBe(false);
      const moved = yield* publish(item, film(105, "B"));
      expect(moved.encoded).toBe(180);
      expect(moved.mixed).toBe(false);
      const restored = yield* publish(item, film(90, "A"));
      expect(restored.encoded).toBe(0);
    }),
  20000,
);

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
  "two concurrent editors in the same workspace share a single encode for identical footage",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const other = yield* Layer.build(Workspace.layer(ws.root));

      const [a, b] = yield* Effect.all([
        createItem({ title: "Project A" }),
        createItem({ title: "Project B" }),
      ]);

      const scene = defineVideo({ ...cut([caption(0)], 90), width: 1080, height: 1920 });

      const [one, two] = yield* Effect.all(
        [publish(a, scene), publish(b, scene).pipe(Effect.provideContext(other))],
        { concurrency: 2 },
      );

      expect(one.encoded + two.encoded).toBe(90);
      expect(yield* ws.digest(one.output)).toBe(yield* ws.digest(two.output));
    }),
  20000,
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

live(
  "a requested download finishes for its captured edit without publishing over a newer edit",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Latest" });
      yield* saveFilm(item, cut([caption(0, "Before")]), undefined);
      const before = Option.getOrThrow(yield* liveComposition(item));
      const plan = yield* exportPlan(item, before.revision);
      const jobs = yield* makeRenders;
      const request = { item: item.id, command: COMPOSITION_COMMAND };
      yield* jobs.start({ ...request, composition: { ...plan, download: before } });
      yield* saveFilm(item, cut([caption(0, "After")]), before.revision);
      const ready = Option.getOrThrow(yield* jobs.wait(item.id, "5 seconds"));
      expect(ready.status).toBe("done");
      const ws = yield* Workspace;
      expect(yield* ws.exists(item.dir + "/Master.mp4")).toBeFalse();
      const digest = Option.getOrThrow(Option.fromUndefinedOr(ready.digest));
      expect(yield* ws.digest(item.dir + "/" + ready.output)).toBe(digest);
      const current = Option.getOrThrow(yield* liveComposition(item));
      yield* jobs.start({ ...request, composition: yield* exportPlan(item, current.revision) });
      expect(Option.getOrThrow(yield* jobs.wait(item.id, "5 seconds")).status).toBe("done");
      expect(yield* ws.digest(item.dir + "/Master.mp4")).not.toBe(digest);
      expect(
        Option.getOrThrow(yield* liveComposition(yield* getItem(item.id))).published,
      ).toBeTrue();
    }),
  15000,
);

it.live("abandoning the only subscriber cancels the encoder and releases its key for a retry", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const dir = `${CACHE}/.client`;
    yield* ws.safeDirectory(dir);
    const began = yield* Deferred.make<void>();
    const stopped = yield* Deferred.make<void>();

    const active = yield* Effect.forkChild(
      materialize("shot.mp4", dir, "export", () =>
        Deferred.succeed(began, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
        ),
      ),
    );

    yield* Deferred.await(began);
    yield* Fiber.interrupt(active);
    expect(yield* Deferred.isDone(stopped)).toBeTrue();
    yield* materialize("shot.mp4", dir, "selection", (file) => ws.writeText(file, "Latest"));
    expect(yield* ws.readText(`${dir}/shot.mp4`)).toBe("Latest");
  }),
);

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
