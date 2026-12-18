import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { Effect, Option, Schema } from "effect";

import { InvalidRequest } from "../src/core/errors.ts";
import { FormatDoc } from "../src/core/formatSchema.ts";
import { createItem } from "../src/core/items.ts";
import {
  aspectFromName,
  aspectOf,
  checkVideo,
  parseProbe,
  parseShowinfoTimes,
  toMediaFiles,
} from "../src/core/media.ts";
import { importMedia } from "../src/core/mediaImport.ts";
import { frameTimes } from "../src/core/preprocess.ts";
import { runChecked } from "../src/core/process.ts";
import { makeRenders } from "../src/core/render.ts";
import { frameRate, verifyItem } from "../src/core/verify.ts";
import { readPreview } from "../src/core/videoPreview.ts";
import { Workspace } from "../src/core/workspace.ts";
import { eventually, testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

describe("media names", () => {
  test("reads the aspect prefix", () => {
    expect(aspectFromName("[9x16] video.mp4")).toEqual(Option.some("9x16"));
    expect(aspectFromName("[3x4] 01-cover.jpg")).toEqual(Option.some("3x4"));
    expect(aspectFromName("[2x3] odd.jpg")).toEqual(Option.none());
    expect(aspectFromName("video.mp4")).toEqual(Option.none());
  });

  test("keeps only media files", () => {
    const files = toMediaFiles([
      { name: "[9x16] video.mp4", dir: false, size: 1, mtime: 1 },
      { name: "notes.md", dir: false, size: 1, mtime: 1 },
      { name: "frames", dir: true, size: 0, mtime: 1 },
      { name: "cover.PNG", dir: false, size: 1, mtime: 1 },
    ]);

    expect(files.map((f) => [f.name, f.kind, f.aspect])).toEqual([
      ["[9x16] video.mp4", "video", "9x16"],
      ["cover.PNG", "image", undefined],
    ]);
  });

  test("matches a frame size to a listed aspect within 2%", () => {
    expect(aspectOf(1080, 1920)).toEqual(Option.some("9x16"));
    expect(aspectOf(1080, 1350)).toEqual(Option.some("4x5"));
    expect(aspectOf(1000, 1000)).toEqual(Option.some("1x1"));
    expect(aspectOf(1000, 1500)).toEqual(Option.none());
    expect(aspectOf(0, 1920)).toEqual(Option.none());
  });
});

const probeJson = {
  streams: [
    {
      codec_type: "video",
      codec_name: "h264",
      width: 1080,
      height: 1920,
      avg_frame_rate: "30000/1001",
      start_time: "0.000000",
    },
    { codec_type: "audio", codec_name: "aac", start_time: "0.000000" },
  ],
  format: { duration: "21.5" },
};

describe("probe checks", () => {
  test("parses ffprobe output", () => {
    expect(parseProbe(probeJson)).toEqual({
      duration: 21.5,
      width: 1080,
      height: 1920,
      fps: 29.97,
      hasAudio: true,
      videoCodec: "h264",
      audioCodec: "aac",
      videoStart: 0,
      audioStart: 0,
    });
  });

  test("passes a clean 9:16 master", () => {
    const checks = checkVideo(parseProbe(probeJson), { aspect: "9x16" });

    expect(checks.every((c) => c.ok)).toBe(true);
  });

  test("flags missing audio, low resolution, drift, and format rules", () => {
    const silent = parseProbe({
      streams: [
        {
          codec_type: "video",
          codec_name: "h264",
          width: 720,
          height: 1280,
          avg_frame_rate: "24/1",
        },
      ],
      format: { duration: "70" },
    });

    const format = Schema.decodeSync(FormatDoc)({
      title: "t",
      summary: "s",
      fps: 30,
      duration: { min: 10, max: 45 },
    });

    const failed = checkVideo(silent, { aspect: "9x16", format }).flatMap((c) =>
      c.ok ? [] : [c.name],
    );

    expect(failed).toEqual(["resolution", "audio", "fps", "duration"]);

    const [video] = probeJson.streams;

    const drift = parseProbe({
      ...probeJson,
      streams: [
        ...(video === undefined ? [] : [video]),
        { codec_type: "audio", codec_name: "aac", start_time: "0.2" },
      ],
    });

    expect(checkVideo(drift, {}).find((c) => c.name === "stream start")?.ok).toBe(false);
  });
});

describe("video preprocessing", () => {
  test("parses showinfo cut times", () => {
    const stderr =
      "[Parsed_showinfo_1 @ 0x1] n:0 pts:1 pts_time:1.234 duration\n[Parsed_showinfo_1] n:1 pts_time:5.5 ";

    expect(parseShowinfoTimes(stderr)).toEqual([1.23, 5.5]);
  });

  test("samples the hook densely", () => {
    expect(frameTimes(6.2)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6]);
    expect(frameTimes(1.2)).toEqual([0, 0.5, 1]);
    // ffmpeg has no frame to seek to at the very end.
    expect(frameTimes(2)).toEqual([0, 0.5, 1, 1.5]);
  });
});

const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;

const liveWithFfmpeg: typeof it.live = hasFfmpeg ? it.live : (name) => test.skip(name, () => {});

const makeVideo = (path: string) =>
  runChecked("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=180x320:rate=30:duration=2",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=2",
    "-pix_fmt",
    "yuv420p",
    "-shortest",
    path,
  ]);

describe("media in a workspace", () => {
  it.live("refuses to import a file that is not media", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;

      yield* ws.writeText("notes.txt", "hi");

      const error = yield* Effect.flip(
        Effect.flatMap(createItem({ title: "Clip" }), (item) =>
          importMedia(item.id, join(ws.root, "notes.txt"), "notes.txt"),
        ),
      );

      expect(error).toBeInstanceOf(InvalidRequest);
    }),
  );

  it.live("uploads of one name at the same time each keep a file of their own", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Clip" });
      const bodies = Array.from({ length: 8 }, (_, n) => `Video ${n}`);

      yield* Effect.forEach(bodies, (body, n) => ws.writeText(`uploads/${n}.bin`, body));

      const imported = yield* Effect.forEach(
        bodies,
        (_, n) => importMedia(item.id, join(ws.root, `uploads/${n}.bin`), "clip.mp4"),
        { concurrency: "unbounded" },
      );

      const names = imported.map((upload) => upload.name);
      const saved = yield* Effect.forEach(names, (name) => ws.readText(`${item.dir}/${name}`));

      expect(new Set(names).size).toBe(bodies.length);
      expect(saved.toSorted()).toEqual(bodies.toSorted());
    }),
  );

  liveWithFfmpeg(
    "imports uploads with a probed aspect tag and unique names, then verifies them",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const source = join(ws.root, "upload.mp4");

        yield* makeVideo(source);

        const item = yield* createItem({ title: "Clip" });
        const first = yield* importMedia(item.id, source, "[1x1] My Clip.mp4");
        const second = yield* importMedia(item.id, source, "My Clip.mp4");
        const reports = yield* verifyItem(item.id);

        expect(first.name).toBe("[9x16] My Clip.mp4");
        expect(second.name).toBe("[9x16] My Clip-2.mp4");
        expect(reports.map((report) => report.file)).toEqual([
          "[9x16] My Clip-2.mp4",
          "[9x16] My Clip.mp4",
        ]);
        expect(reports[0]?.checks.find((check) => check.name === "audio")?.ok).toBe(true);
        expect(reports[0]?.checks.find((check) => check.name === "resolution")?.ok).toBe(false);
      }),
    20_000,
  );

  liveWithFfmpeg(
    "a finished render prepares the first frame and timeline without opening the editor",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const item = yield* createItem({ title: "Clip" });
        const output = `${item.dir}/final.mp4`;
        const jobs = yield* makeRenders;
        yield* makeVideo(join(ws.root, "original.mp4"));
        yield* jobs.start({ item: item.id, command: `cp original.mp4 ${output}`, output });
        expect(Option.getOrThrow(yield* jobs.wait(item.id, "5 seconds")).status).toBe("done");

        const key = { id: item.id, file: "final.mp4", ...(yield* ws.stat(output)) };
        yield* eventually(Effect.map(readPreview(key), Option.isSome)).pipe(
          Effect.timeout("6 seconds"),
        );
        const saved = Option.getOrThrow(yield* readPreview(key));

        expect(saved).toMatchObject({ width: 180, height: 320, fps: 30, duration: 2 });
        expect(new Set(saved.frames).size).toBeGreaterThan(1);
        expect(saved.poster).not.toBe(saved.frames[0]);
      }),
    15000,
  );

  liveWithFfmpeg(
    "reads a video's frame rate for the editor, and refuses a file the item lacks",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const source = join(ws.root, "upload.mp4");

        yield* makeVideo(source);

        const item = yield* createItem({ title: "Clip" });
        const video = yield* importMedia(item.id, source, "clip.mp4");
        const missing = yield* Effect.flip(frameRate(item.id, "nope.mp4"));

        expect(yield* frameRate(item.id, video.name)).toBe(30);
        expect(missing._tag).toBe("NotFound");
      }),
    20_000,
  );
});
