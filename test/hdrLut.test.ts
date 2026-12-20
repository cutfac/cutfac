import { expect, spyOn, test } from "bun:test";

import { Effect, Option } from "effect";

import { probeSource, type SourceColor } from "../src/core/compositionSource.ts";
import { filterPath } from "../src/core/filterPath.ts";
import * as hdrModule from "../src/core/hdrLut.ts";
import {
  HDR_LUT_VERSION,
  hdrFilter,
  hdrLut,
  hdrLutCube,
  hdrLutSize,
  hdrSource,
  hdrToSdr,
  type HdrSource,
} from "../src/core/hdrLut.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;

const live: typeof it.live = hasFfmpeg ? it.live : (name) => test.skip(name, () => {});

const color = (extra: Partial<SourceColor>): SourceColor => ({
  transfer: "sdr",
  primaries: "bt709",
  matrix: "bt709",
  range: "limited",
  ...extra,
});

const hlg2020: HdrSource = {
  transfer: "hlg",
  primaries: "bt2020",
  matrix: "bt2020",
  range: "limited",
};

const hlg709: HdrSource = {
  transfer: "hlg",
  primaries: "bt709",
  matrix: "bt709",
  range: "limited",
};

const pq2020: HdrSource = {
  transfer: "pq",
  primaries: "bt2020",
  matrix: "bt2020",
  range: "limited",
};

const pq709: HdrSource = {
  transfer: "pq",
  primaries: "bt709",
  matrix: "bt709",
  range: "limited",
};

const all = [hlg2020, hlg709, pq2020, pq709] as const;

test("hdrSource carries transfer, primaries, matrix and range for HDR sources only", () => {
  expect(hdrSource(color({}))).toEqual(Option.none());
  expect(hdrSource(color({ transfer: "hlg", primaries: "bt2020", matrix: "bt2020" }))).toEqual(
    Option.some(hlg2020),
  );
  expect(hdrSource(color({ transfer: "pq", primaries: "bt709", matrix: "bt709" }))).toEqual(
    Option.some(pq709),
  );
  expect(hdrSource(color({ transfer: "hlg", primaries: "bt2020", matrix: "bt601" }))).toEqual(
    Option.some({ transfer: "hlg", primaries: "bt2020", matrix: "bt601", range: "limited" }),
  );
  expect(
    hdrSource(color({ transfer: "hlg", primaries: "bt2020", matrix: "bt2020", range: "full" })),
  ).toEqual(Option.some({ ...hlg2020, range: "full" }));
});

test("hdrSource maps other primaries and matrices to BT.2020 for HLG and PQ", () => {
  expect(hdrSource(color({ transfer: "hlg", primaries: "other", matrix: "other" }))).toEqual(
    Option.some(hlg2020),
  );
  expect(hdrSource(color({ transfer: "pq", primaries: "other", matrix: "bt601" }))).toEqual(
    Option.some({ transfer: "pq", primaries: "bt2020", matrix: "bt601", range: "limited" }),
  );
});

test("black maps to black and peak white maps to white", () => {
  for (const source of all) {
    expect(hdrToSdr(source, [0, 0, 0])).toEqual([0, 0, 0]);

    for (const value of hdrToSdr(
      source,
      source.transfer === "hlg" ? [1, 1, 1] : [0.751827, 0.751827, 0.751827],
    ))
      expect(value).toBeCloseTo(1, 6);
  }
});

test("HLG 75% and PQ 203 nits land on the SDR reference white knee", () => {
  const reference = 0.735357;

  for (const source of all) {
    const signal = source.transfer === "hlg" ? 0.75 : 0.580689;

    expect(hdrToSdr(source, [signal, signal, signal])[0]).toBeCloseTo(reference, 3);
  }
});

test("neutral signal stays neutral and rises monotonically", () => {
  const levels = Array.from({ length: 21 }, (_, index) => index / 20);

  for (const source of all) {
    const outputs = levels.map((level) => hdrToSdr(source, [level, level, level]));

    for (const [r, g, b] of outputs) {
      expect(Math.abs(r - g)).toBeLessThan(1e-3);
      expect(Math.abs(r - b)).toBeLessThan(1e-3);
    }

    for (let index = 1; index < outputs.length; index++)
      expect(outputs[index]?.[0]).toBeGreaterThanOrEqual(outputs[index - 1]?.[0] ?? 0);
  }
});

test("wide-gamut primaries stay inside the BT.709 SDR range", () => {
  const corners = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 1, 0],
    [0, 1, 1],
    [1, 0, 1],
    [1, 1, 1],
    [0.032, 0.776, 0],
    [0.713, 0, 0.76],
  ] as const;

  for (const source of all) {
    for (const corner of corners) {
      for (const value of hdrToSdr(source, corner)) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  }

  const green = hdrToSdr(hlg2020, [0.032, 0.776, 0]);

  expect(green[0]).toBe(0);
  expect(green[1]).toBeCloseTo(0.8033, 2);
  expect(green[2]).toBe(0);
});

test("BT.709-primaries HLG skips the BT.2020 gamut matrix", () => {
  const wide = hdrToSdr(hlg2020, [0.75, 0.75, 0]);
  const native = hdrToSdr(hlg709, [0.75, 0.75, 0]);

  expect(wide[0]).toBeCloseTo(0.755, 3);
  expect(wide[1]).toBeCloseTo(0.7343, 3);
  expect(native[0]).toBeCloseTo(0.7307, 3);
  expect(native[1]).toBeCloseTo(0.7307, 3);
  expect(native[2]).toBe(0);

  const green = hdrToSdr(hlg709, [0.032, 0.776, 0]);

  expect(green[0]).toBeCloseTo(0.008, 3);
  expect(green[1]).toBeCloseTo(0.7667, 3);
  expect(green[2]).toBe(0);

  const red = hdrToSdr(hlg709, [1, 0, 0]);

  expect(red[0]).toBeCloseTo(1, 6);
  expect(red[1]).toBe(0);
  expect(red[2]).toBe(0);
});

test("the cube is deterministic, sized and bounded", () => {
  const cube = hdrLutCube(hlg2020);
  const lines = cube.trimEnd().split("\n");

  expect(lines.slice(0, 4)).toEqual([
    `TITLE "Cutfac HLG BT2020 BT.2100 to BT.709 SDR v${HDR_LUT_VERSION}"`,
    `LUT_3D_SIZE ${hdrLutSize}`,
    "DOMAIN_MIN 0 0 0",
    "DOMAIN_MAX 1 1 1",
  ]);
  expect(lines.length).toBe(4 + hdrLutSize ** 3);
  expect(lines[4]).toBe("0.000000 0.000000 0.000000");
  expect(lines.at(-1)).toBe("1.000000 1.000000 1.000000");
  expect(cube).toBe(hdrLutCube(hlg2020));
  expect(hdrLutCube(pq2020)).not.toBe(cube);
  expect(hdrLutCube(hlg709)).not.toBe(cube);

  for (const line of lines.slice(4)) {
    const values = line.split(" ");

    expect(values.length).toBe(3);

    for (const value of values) {
      const number = Number(value);

      expect(Number.isFinite(number)).toBe(true);
      expect(number).toBeGreaterThanOrEqual(0);
      expect(number).toBeLessThanOrEqual(1);
    }
  }
});

it.effect("hdrLut generates the cube once across different folders", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const cube = hdrLutCube(pq709);
    const spy = spyOn(hdrModule, "hdrLutCube");
    const first = yield* hdrLut("first", pq709);
    const second = yield* hdrLut("second", pq709);
    const generated = spy.mock.calls.length;

    spy.mockRestore();

    const name = `hdr-pq-bt709-to-srgb-bt709-v${HDR_LUT_VERSION}.cube`;

    expect(generated).toBe(1);
    expect(first).toBe(yield* ws.abs(`first/${name}`));
    expect(second).toBe(yield* ws.abs(`second/${name}`));
    expect(first).not.toBe(second);
    expect(yield* ws.readText(`first/${name}`)).toBe(cube);
    expect(yield* ws.readText(`second/${name}`)).toBe(cube);
  }),
);

it.effect("hdrLut writes once per transfer and primaries with a versioned name", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const wide = `cache/luts/hdr-hlg-bt2020-to-srgb-bt709-v${HDR_LUT_VERSION}.cube`;
    const native = `cache/luts/hdr-hlg-bt709-to-srgb-bt709-v${HDR_LUT_VERSION}.cube`;
    const path = yield* hdrLut("cache/luts", hlg2020);

    expect(path).toBe(yield* ws.abs(wide));
    expect(yield* ws.readText(wide)).toBe(hdrLutCube(hlg2020));

    yield* ws.writeText(wide, "kept");
    expect(yield* hdrLut("cache/luts", hlg2020)).toBe(path);
    expect(yield* ws.readText(wide)).toBe("kept");
    expect(yield* hdrLut("cache/luts", hlg709)).toBe(yield* ws.abs(native));
    expect(yield* hdrLut("cache/luts", pq2020)).toBe(
      yield* ws.abs(`cache/luts/hdr-pq-bt2020-to-srgb-bt709-v${HDR_LUT_VERSION}.cube`),
    );
  }),
);

test("hdrFilter declares the source matrix, range and the RGB LUT chain", () => {
  const filter = hdrFilter("/tmp/lut.cube", hlg2020);

  expect(filter).toBe(
    "scale=in_color_matrix=bt2020:in_range=tv:flags=bilinear+accurate_rnd+full_chroma_int,format=gbrp16le,lut3d=file=/tmp/lut.cube:interp=tetrahedral",
  );
  expect(hdrFilter("/tmp/lut.cube", { ...hlg2020, range: "full" })).toBe(
    "scale=in_color_matrix=bt2020:in_range=pc:flags=bilinear+accurate_rnd+full_chroma_int,format=gbrp16le,lut3d=file=/tmp/lut.cube:interp=tetrahedral",
  );
  expect(filter.startsWith(",")).toBe(false);
  expect(filter.endsWith(",")).toBe(false);
  expect(hdrFilter("/tmp/lut.cube", hlg709)).toContain("in_color_matrix=bt709:in_range=tv:");
  expect(
    hdrFilter("/tmp/lut.cube", {
      transfer: "hlg",
      primaries: "bt2020",
      matrix: "bt601",
      range: "limited",
    }),
  ).toContain("in_color_matrix=bt601:");
  expect(filterPath("a:b")).toBe("a\\\\:b");
  expect(filterPath("a,b")).toBe("a\\,b");
  expect(filterPath("a;b")).toBe("a\\;b");
  expect(filterPath("a[b]c")).toBe("a\\[b\\]c");
  expect(filterPath("a'b")).toBe("a\\\\\\'b");
  expect(filterPath("a\\b")).toBe("a\\\\\\\\b");
});

live(
  "a LUT path with spaces, Korean, quotes, a colon, a comma and a backslash works in ffmpeg",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const dir = "luts 한 'quo' : , \\";

      yield* ws.writeText(`${dir}/hdr '한' : , \\.cube`, hdrLutCube(hlg2020));

      const out = yield* ws.abs("lut.raw");
      const filter = hdrFilter(yield* ws.abs(`${dir}/hdr '한' : , \\.cube`), hlg2020);

      yield* runChecked("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc=s=32x32:r=30:d=0.1",
        "-vf",
        `format=yuv420p,${filter},format=rgb24`,
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        out,
      ]);

      expect((yield* ws.stat("lut.raw")).size).toBe(32 * 32 * 3);
    }),
  20000,
);

live(
  "a BT.709-primaries HLG clip decodes with the BT.709 matrix and no gamut matrix",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const file = yield* ws.abs("hlg709.mp4");

      yield* runChecked("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc=s=32x32:r=30:d=0.1",
        "-vf",
        "format=yuv420p10le,setparams=range=limited:colorspace=bt709:color_primaries=bt709:color_trc=arib-std-b67",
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

      const info = yield* probeSource(file, yield* ws.identity("hlg709.mp4"));
      const source = Option.getOrThrow(hdrSource(info.color));

      expect(info.color).toEqual({
        transfer: "hlg",
        primaries: "bt709",
        matrix: "bt709",
        range: "limited",
      });
      expect(source).toEqual(hlg709);

      const lut = yield* hdrLut("luts", source);

      const decode = (matrix: HdrSource["matrix"], out: string) =>
        runChecked("ffmpeg", [
          "-y",
          "-v",
          "error",
          "-i",
          file,
          "-vf",
          `${hdrFilter(lut, { ...source, matrix })},format=rgb24`,
          "-frames:v",
          "1",
          "-f",
          "rawvideo",
          out,
        ]);

      const right = yield* ws.abs("right.raw");

      const wrong = yield* ws.abs("wrong.raw");

      yield* decode(source.matrix, right);
      yield* decode("bt2020", wrong);

      const actual = yield* ws.peekBytes(right, 32 * 32 * 3);
      const other = yield* ws.peekBytes(wrong, 32 * 32 * 3);

      expect(actual.length).toBe(32 * 32 * 3);
      expect(other.length).toBe(32 * 32 * 3);
      expect(actual).not.toEqual(other);
    }),
  20000,
);

live(
  "a full-range HLG clip decodes with in_range=pc and matches the expected levels",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const file = yield* ws.abs("hlg-full.mp4");

      yield* runChecked("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=64x64:r=30:d=0.2",
        "-vf",
        "format=yuv420p10le,geq=lum=767:cb=512:cr=512,setparams=range=full:colorspace=bt709:color_primaries=bt709:color_trc=arib-std-b67",
        "-c:v",
        "libx265",
        "-preset",
        "ultrafast",
        "-crf",
        "16",
        "-x265-params",
        "log-level=error",
        "-pix_fmt",
        "yuv420p10le",
        file,
      ]);

      const info = yield* probeSource(file, yield* ws.identity("hlg-full.mp4"));
      const source = Option.getOrThrow(hdrSource(info.color));

      expect(info.color).toEqual({
        transfer: "hlg",
        primaries: "bt709",
        matrix: "bt709",
        range: "full",
      });
      expect(source.range).toBe("full");

      const lut = yield* hdrLut("luts", source);

      const decode = (given: HdrSource, out: string) =>
        runChecked("ffmpeg", [
          "-y",
          "-v",
          "error",
          "-i",
          file,
          "-vf",
          `${hdrFilter(lut, given)},format=rgb24`,
          "-frames:v",
          "1",
          "-f",
          "rawvideo",
          out,
        ]);

      const fullOut = yield* ws.abs("full.raw");

      const limitedOut = yield* ws.abs("limited.raw");

      yield* decode(source, fullOut);
      yield* decode({ ...source, range: "limited" }, limitedOut);

      const full = yield* ws.peekBytes(fullOut, 64 * 64 * 3);
      const limited = yield* ws.peekBytes(limitedOut, 64 * 64 * 3);
      const signal = 767 / 1023;
      const expected = hdrToSdr(source, [signal, signal, signal])[0] * 255;

      expect(full.length).toBe(64 * 64 * 3);
      expect(limited.length).toBe(64 * 64 * 3);

      for (const channel of full.subarray(0, 3))
        expect(Math.abs(channel - expected)).toBeLessThan(2);

      expect(full[0]).not.toBe(limited[0]);
      expect(Math.abs((limited[0] ?? 0) - expected)).toBeGreaterThan(10);
    }),
  20000,
);
