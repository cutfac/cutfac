import { expect, test } from "bun:test";

import { Effect, Option, Schema } from "effect";

import {
  changedRanges,
  COMPOSITION_COMMAND,
  defineVideo,
  frameAt,
  layerBounds,
  placement,
  sampleAt,
  secondsAt,
  timeline,
  type Composition,
  type FrameRange,
  type Visual,
} from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { liveComposition, loadFilm, saveFilm, sourceFile } from "../src/core/compositionStore.ts";
import { StaleRevision } from "../src/core/errors.ts";
import { undo, redo } from "../src/core/history.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { makeRenders, requestStop } from "../src/core/render.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const fps = { num: 30000, den: 1001 };

const first = { id: "a", frames: 15, background: "#202040", layers: [] };

const second = { id: "b", frames: 18, background: "#332211", layers: [] };

const film = (title: string) =>
  defineVideo({
    version: 1,
    output: "[1x1] Film.mp4",
    width: 240,
    height: 240,
    fps,
    scenes: [
      first,
      {
        ...second,
        layers: [
          {
            id: "bar",
            kind: "box",
            x: 64,
            y: 90,
            width: 70,
            height: 41,
            color: "#fe2137",
            toX: 153,
            opacity: 0.5,
            from: 1,
            until: 14,
          },
          { id: "caption", kind: "text", text: title, color: "#ffffff", x: 120, y: 135, size: 36 },
        ],
      },
      { ...first, id: "c" },
    ],
  });

test("fractional-rate boundaries neither skip frames nor accumulate sample rounding", () => {
  expect(frameAt(fps, secondsAt(fps, 7991))).toBe(7991);
  expect(sampleAt(fps, 30000)).toBe(48048000);
});

test("inserting a scene doesn't flag shifted downstream graphics", () => {
  const a = film("컷팩");
  const b = { ...a, scenes: [{ ...first, id: "before" }, ...a.scenes] };
  expect(changedRanges(a, b)).toEqual([{ from: 0, until: 15 }]);
  expect(timeline(b).at(-1)?.until).toBe(63);
});

it.live("rejects edits based on a stale revision and refuses out-of-item sources", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Safe" });
    yield* saveFilm(item, film("One"), undefined);
    const stale = yield* Effect.flip(saveFilm(item, film("Two"), undefined));
    expect(stale).toBeInstanceOf(StaleRevision);
    expect(stale).toMatchObject({
      part: "film",
      message: "The composition changed. Read it again before saving.",
    });
    expect(yield* loadFilm(item)).toEqual(film("One"));
    yield* ws.writeText(
      sourceFile(item),
      JSON.stringify({ ...film("Two"), music: { src: "../other.mp3" } }),
    );
    expect((yield* Effect.flip(loadFilm(item)))._tag).toBe("InvalidRequest");
  }),
);

const render = Effect.fnUntraced(function* (id: string, next: Composition, range?: FrameRange) {
  const item = yield* getItem(id);
  const current = yield* liveComposition(item);
  yield* saveFilm(item, next, Option.getOrUndefined(Option.map(current, (d) => d.revision)));
  const snapshot = Option.getOrThrow(yield* liveComposition(item));
  const plan = yield* exportPlan(item, snapshot.revision, range);

  return yield* exportComposition(item, { ...plan, record: true }, () => Effect.void);
});

const frames = Effect.fnUntraced(function* (file: string) {
  const ws = yield* Workspace;

  const lines = yield* runChecked("ffmpeg", [
    "-loglevel",
    "error",
    "-i",
    yield* ws.abs(file),
    "-map",
    "0:v",
    "-f",
    "framemd5",
    "-",
  ]);

  return lines
    .split("\n")
    .flatMap((line) => (line.startsWith("0,") ? [line.split(",").at(-1)?.trim()] : []));
});

live(
  "a title change encodes one shot, matches a cold decode and restores the editable version on undo",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Edit" });
      const start = yield* render(item.id, film("컷팩"));
      const initial = yield* frames(start.output);
      expect(initial).toHaveLength(48);
      expect(start.encoded).toBe(33);
      const changed = yield* render(item.id, film("Cut"));
      expect(changed.encoded).toBe(18);
      const edited = yield* frames(changed.output);

      const packets = yield* runChecked("ffprobe", [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "packet=pts,dts,duration,flags",
        "-of",
        "json",
        yield* ws.abs(changed.output),
      ]);

      const video = yield* Schema.decodeEffect(
        Schema.fromJsonString(
          Schema.Struct({
            packets: Schema.Array(
              Schema.Struct({
                pts: Schema.Int,
                dts: Schema.Int,
                duration: Schema.Int,
                flags: Schema.String,
              }),
            ),
          }),
        ),
      )(packets);

      expect(
        video.packets.every((p, i) => p.pts === i * 1001 && p.dts === p.pts && p.duration === 1001),
      ).toBe(true);
      expect([0, 15, 33].every((i) => video.packets[i]?.flags.includes("K"))).toBe(true);
      expect(edited.slice(0, 15)).toEqual(initial.slice(0, 15));
      expect(edited.slice(15, 33)).not.toEqual(initial.slice(15, 33));
      expect(edited.slice(33)).toEqual(initial.slice(33));
      yield* ws.remove(".cutfac/segments");
      const cold = yield* render(item.id, film("Cut"));
      expect(yield* frames(cold.output)).toEqual(edited);
      const clip = yield* render(item.id, film("Cut"), { from: 12, until: 16 });
      expect(yield* frames(clip.output)).toHaveLength(4);
      expect(yield* frames(start.output)).toEqual(edited);
      yield* undo(item.id);
      expect(yield* loadFilm(item)).toEqual(film("컷팩"));
      expect(yield* frames(start.output)).toEqual(initial);
      yield* redo(item.id);
      expect(yield* loadFilm(item)).toEqual(film("Cut"));
    }),
  30000,
);

live(
  "a late audio cue begins on its frame and a gain change leaves the picture intact",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Sound" });
      const ws = yield* Workspace;
      const src = "ping.wav";
      yield* runChecked("ffmpeg", [
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=1000:sample_rate=48000:duration=0.25",
        yield* ws.abs(`${item.dir}/${src}`),
      ]);

      const cut = (volume: number) => ({
        ...film("One"),
        scenes: [first, { ...second, audio: { src, volume } }],
      });

      const original = yield* render(item.id, cut(1));
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-i",
        yield* ws.abs(original.output),
        "-map",
        "0:a",
        "-f",
        "s16le",
        "-ac",
        "1",
        "-ar",
        "48000",
        yield* ws.abs("read.pcm"),
      ]);
      const bytes = yield* ws.peekBytes(yield* ws.abs("read.pcm"), 110000);
      const samples = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2));
      const onset = samples.findIndex((value, i) => i > 1000 && Math.abs(value) > 1000);
      expect(Math.abs(onset - 24024)).toBeLessThan(1601);
      const firstFrames = yield* frames(original.output);
      const edited = yield* render(item.id, cut(0.3));
      expect(edited.encoded).toBe(0);
      expect(yield* frames(edited.output)).toEqual(firstFrames);
    }),
  20000,
);

live(
  "changing a draft while shots finish cannot overwrite the last export or the newer draft",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Race" });
      const original = yield* render(item.id, film("Before"));
      const digest = yield* ws.digest(original.output);
      const { revision } = Option.getOrThrow(yield* liveComposition(item));
      yield* saveFilm(item, film("Slow"), revision);
      const next = Option.getOrThrow(yield* liveComposition(item));
      const plan = yield* exportPlan(item, next.revision);

      const error = yield* Effect.flip(
        exportComposition(item, plan, (line) =>
          line.startsWith("Rendered")
            ? ws.writeText(sourceFile(item), JSON.stringify(film("Latest"))).pipe(Effect.orDie)
            : Effect.void,
        ),
      );

      expect(error.message).toContain("changed");
      expect(yield* ws.digest(original.output)).toBe(digest);
      expect(yield* loadFilm(item)).toEqual(film("Latest"));
    }),
  20000,
);

live(
  "damaged persistent segments are replaced before being sent to the muxer",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Cache" });
      const original = yield* render(item.id, film("Original"));
      const expected = yield* frames(original.output);
      const dir = ".cutfac/segments";
      const part = (yield* ws.list(dir)).find((f) => f.name.endsWith(".mp4"));
      yield* ws.writeText(`${dir}/${part?.name}`, "truncated");
      const recovered = yield* render(item.id, film("Original"));
      expect(recovered.encoded).toBeGreaterThan(0);
      expect(recovered.mixed).toBe(false);
      expect(yield* frames(recovered.output)).toEqual(expected);
    }),
  20000,
);

it.live("a composition cannot adopt an unrelated MP4, even before its first export", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Private" });
    const draft = film("Cover");
    const file = `${item.dir}/${draft.output}`;
    yield* ws.writeText(file, "unzipped original");
    const error = yield* Effect.flip(saveFilm(item, draft, undefined));
    expect(error._tag).toBe("Conflict");
    expect(yield* ws.exists(sourceFile(item))).toBe(false);
    expect(yield* ws.readText(file)).toBe("unzipped original");
  }),
);

test("an edit points to the new cut after a deletion or a move without marking all later scenes", () => {
  const a = film("A");
  const after = { ...a, scenes: a.scenes.filter((s) => s.id !== "b") };
  expect(changedRanges(a, after)).toEqual([{ from: 15, until: 16 }]);
  const b = { ...a, scenes: [...a.scenes.slice(1), first] };
  expect(changedRanges(a, b)).toEqual([{ from: 33, until: 48 }]);
});

live(
  "a stop during a fast cache hit leaves the old master intact, then releases the item for a retry",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Stop" });
      const original = yield* render(item.id, film("Before"));
      const checksum = yield* ws.digest(original.output);
      const base = Option.getOrThrow(yield* liveComposition(item));
      const cut = film("Before");
      yield* saveFilm(item, { ...cut, scenes: cut.scenes.toReversed() }, base.revision);
      const doc = Option.getOrThrow(yield* liveComposition(item));
      const composition = yield* exportPlan(item, doc.revision);
      const jobs = yield* makeRenders;
      const request = { item: item.id, command: COMPOSITION_COMMAND, composition };
      yield* jobs.start(request);
      yield* requestStop(item.id);
      expect(Option.getOrThrow(yield* jobs.wait(item.id, "5 seconds")).status).toBe("stopped");
      expect(yield* ws.digest(original.output)).toBe(checksum);
      yield* jobs.start(request);
      expect(Option.getOrThrow(yield* jobs.wait(item.id, "5 seconds")).status).toBe("done");
      expect(yield* ws.digest(original.output)).not.toBe(checksum);
    }),
  20000,
);

live(
  "decoded pixels follow the preview easing curve, including when a range starts mid-move",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Timing" });
      const ws = yield* Workspace;

      const box: Visual = {
        kind: "box",
        id: "block",
        x: 12,
        y: 32,
        width: 10,
        height: 10,
        color: "#ffffff",
        toX: 112,
        from: 1,
        until: 6,
        easing: "easeInOut",
      };

      const scene = { id: "shot", background: "#000000", frames: 7, layers: [box] };
      const design = defineVideo({ ...film("Any"), width: 128, height: 64, scenes: [scene] });
      const clip = yield* render(item.id, design, { from: 2, until: 7 });
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-i",
        yield* ws.abs(clip.output),
        "-map",
        "0:v:0",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "gray",
        yield* ws.abs("pixels.raw"),
      ]);
      const decoded = yield* ws.peekBytes(yield* ws.abs("pixels.raw"), 128 * 64 * 5);

      const starts = Array.from({ length: 5 }, (_, i) => {
        const offset = (i * 64 + 32) * 128;

        return decoded.subarray(offset, offset + 128).findIndex((n) => n > 128);
      });

      const span = placement(box, scene.frames);
      expect(starts).toEqual([23, 57, 91, 107, -1]);
      expect(starts.slice(0, 4)).toEqual([2, 3, 4, 5].map((i) => layerBounds(box, span, i, 128).x));
    }),
  15000,
);

const artwork = (name: string) =>
  defineVideo({
    ...film("Image"),
    scenes: [
      first,
      {
        ...second,
        layers: [
          {
            id: "image",
            kind: "image",
            x: 120,
            y: 120,
            width: 144,
            height: 96,
            src: `references/${name}.png`,
          },
        ],
      },
    ],
  });

live(
  "an image reuses its pixels at a new path, invalidates just its shot on replacement and cannot poison a failed export",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Artwork" });
      const ws = yield* Workspace;
      const file = (name: string) => `${item.dir}/references/${name}.png`;

      const draw = (color: string) =>
        Effect.gen(function* () {
          yield* runChecked("ffmpeg", [
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            `color=c=${color}:s=90x60`,
            "-frames:v",
            "1",
            "-update",
            "1",
            yield* ws.abs(file("photo")),
          ]);
        });

      yield* ws.mkdir(`${item.dir}/references`);
      yield* draw("pink");
      const initial = yield* render(item.id, artwork("photo"));
      const before = yield* frames(initial.output);
      yield* ws.copy(file("photo"), file("same"));
      yield* ws.importFile(yield* ws.abs(file("same")), file("photo"));
      yield* ws.importFile(yield* ws.abs(initial.output), initial.output);
      expect(Option.getOrThrow(yield* liveComposition(yield* getItem(item.id))).published).toBe(
        true,
      );
      yield* render(item.id, artwork("photo"));
      expect((yield* Effect.flip(undo(item.id))).message).toContain("Nothing to undo");
      expect((yield* render(item.id, artwork("same"))).encoded).toBe(0);
      yield* render(item.id, artwork("photo"));
      yield* undo(item.id);
      yield* undo(item.id);
      const restored = Option.getOrThrow(yield* liveComposition(item));
      expect(restored.film).toEqual(artwork("photo"));
      expect(restored.published).toBeTrue();
      yield* draw("yellow");
      const changed = yield* render(item.id, artwork("photo"));
      expect(changed.encoded).toBe(18);
      const after = yield* frames(changed.output);
      expect(after[14]).toBe(before[14]);
      expect(after[15]).not.toBe(before[15]);
      const safe = yield* ws.digest(initial.output);
      yield* ws.writeText(file("photo"), "not an image");
      yield* Effect.flip(render(item.id, artwork("photo")));
      expect(yield* ws.digest(initial.output)).toBe(safe);
      const range = yield* render(item.id, artwork("photo"), { from: 0, until: 15 });
      expect(range.encoded).toBe(0);
    }),
  15000,
);
