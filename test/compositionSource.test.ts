import { expect, test } from "bun:test";

import { Effect } from "effect";

import { probeSource, sourceColor } from "../src/core/compositionSource.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;

const live: typeof it.live = hasFfmpeg ? it.live : (name) => test.skip(name, () => {});

test("sourceColor decodes HLG and PQ ffprobe tags", () => {
  expect(
    sourceColor({
      color_transfer: "arib-std-b67",
      color_primaries: "bt2020",
      color_space: "bt2020nc",
      color_range: "tv",
    }),
  ).toEqual({ transfer: "hlg", primaries: "bt2020", matrix: "bt2020", range: "limited" });
  expect(
    sourceColor({
      color_transfer: "smpte2084",
      color_primaries: "bt2020",
      color_space: "bt2020c",
      color_range: "pc",
    }),
  ).toEqual({ transfer: "pq", primaries: "bt2020", matrix: "bt2020", range: "full" });
});

test("sourceColor reads SDR and BT.601 tags", () => {
  expect(
    sourceColor({
      color_transfer: "bt709",
      color_primaries: "bt709",
      color_space: "bt709",
    }),
  ).toEqual({ transfer: "sdr", primaries: "bt709", matrix: "bt709", range: "limited" });
  expect(
    sourceColor({
      color_transfer: "smpte170m",
      color_primaries: "smpte170m",
      color_space: "smpte170m",
    }),
  ).toEqual({ transfer: "sdr", primaries: "other", matrix: "bt601", range: "limited" });
  expect(
    sourceColor({
      color_transfer: "bt470bg",
      color_primaries: "bt470bg",
      color_space: "bt470bg",
    }),
  ).toEqual({ transfer: "sdr", primaries: "other", matrix: "bt601", range: "limited" });
});

test("sourceColor treats absent and unknown tags as SDR BT.709 and other matrix values as other", () => {
  expect(sourceColor(undefined)).toEqual({
    transfer: "sdr",
    primaries: "bt709",
    matrix: "bt709",
    range: "limited",
  });
  expect(
    sourceColor({
      color_transfer: "unknown",
      color_primaries: "unknown",
      color_space: "unknown",
      color_range: "unknown",
    }),
  ).toEqual({ transfer: "sdr", primaries: "bt709", matrix: "bt709", range: "limited" });
  expect(
    sourceColor({
      color_transfer: "linear",
      color_primaries: "smpte431",
      color_space: "fcc",
      color_range: "pc",
    }),
  ).toEqual({ transfer: "sdr", primaries: "other", matrix: "other", range: "full" });
});

const makeTagged = (name: string, tags: string) =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const file = yield* ws.abs(name);

    yield* runChecked("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=gray:s=64x64:r=30:d=0.2",
      "-vf",
      `format=yuv420p10le,setparams=${tags}`,
      "-c:v",
      "libx265",
      "-preset",
      "ultrafast",
      "-x265-params",
      "log-level=error",
      "-pix_fmt",
      "yuv420p10le",
      file,
    ]);

    return { file, stamp: yield* ws.identity(name) };
  });

live(
  "probeSource reads an HLG-tagged clip's color description",
  () =>
    Effect.gen(function* () {
      const { file, stamp } = yield* makeTagged(
        "hlg.mp4",
        "range=limited:colorspace=bt2020nc:color_primaries=bt2020:color_trc=arib-std-b67",
      );

      const info = yield* probeSource(file, stamp);

      expect(info.width).toBe(64);
      expect(info.color).toEqual({
        transfer: "hlg",
        primaries: "bt2020",
        matrix: "bt2020",
        range: "limited",
      });
    }),
  20000,
);

live(
  "probeSource reads a full-range HLG clip's color description",
  () =>
    Effect.gen(function* () {
      const { file, stamp } = yield* makeTagged(
        "hlg-full.mp4",
        "range=full:colorspace=bt2020nc:color_primaries=bt2020:color_trc=arib-std-b67",
      );

      expect((yield* probeSource(file, stamp)).color).toEqual({
        transfer: "hlg",
        primaries: "bt2020",
        matrix: "bt2020",
        range: "full",
      });
    }),
  20000,
);

live(
  "probeSource reads a PQ-tagged clip's color description",
  () =>
    Effect.gen(function* () {
      const { file, stamp } = yield* makeTagged(
        "pq.mp4",
        "range=limited:colorspace=bt2020nc:color_primaries=bt2020:color_trc=smpte2084",
      );

      expect((yield* probeSource(file, stamp)).color).toEqual({
        transfer: "pq",
        primaries: "bt2020",
        matrix: "bt2020",
        range: "limited",
      });
    }),
  20000,
);

live(
  "probeSource falls back to SDR BT.709 for an untagged clip",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const file = yield* ws.abs("sdr.mp4");

      yield* runChecked("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=gray:s=64x64:r=30:d=0.2",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        file,
      ]);

      const info = yield* probeSource(file, yield* ws.identity("sdr.mp4"));

      expect(info.color).toEqual({
        transfer: "sdr",
        primaries: "bt709",
        matrix: "bt709",
        range: "limited",
      });
    }),
  20000,
);
