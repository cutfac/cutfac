import { Console, Effect, FileSystem, Path } from "effect";

import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { createItem } from "../src/core/items.ts";
import { ffmpeg } from "../src/core/media.ts";
import { Workspace } from "../src/core/workspace.ts";
import type { ParityCase } from "./render-parity-cases.ts";
import { failure } from "./render-parity-error.ts";
import { generateMedia } from "./render-parity-media.ts";

export interface RawFrames {
  readonly bytes: Uint8Array;
  readonly size: number;
}

export interface ExportedCase {
  readonly spec: ParityCase;
  readonly itemId: string;
  readonly exportAbs: string;
  readonly caseRawDir: string;
  readonly frames: ReadonlyArray<number>;
  readonly exportRaw: RawFrames | undefined;
}

const readBytes = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFile(file));

export const decodePng = Effect.fnUntraced(function* (
  png: string,
  rawOut: string,
  width: number,
  height: number,
) {
  yield* ffmpeg([
    "-i",
    png,
    "-frames:v",
    "1",
    "-vf",
    "format=rgb24",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    rawOut,
  ]);
  const bytes = yield* readBytes(rawOut);

  if (bytes.length !== width * height * 3)
    return yield* failure(`PNG ${png} decoded to ${bytes.length} bytes`);

  return bytes;
});

const extractFrames = Effect.fnUntraced(function* (
  input: string,
  frames: ReadonlyArray<number>,
  width: number,
  height: number,
  rawOut: string,
) {
  const select = frames.map((frame) => `eq(n,${frame})`).join("+");

  yield* ffmpeg([
    "-i",
    input,
    "-vf",
    `select='${select}',scale=in_color_matrix=bt709:in_range=tv:flags=full_chroma_int+accurate_rnd,format=rgb24`,
    "-fps_mode",
    "passthrough",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    rawOut,
  ]);

  const bytes = yield* readBytes(rawOut);
  const size = width * height * 3;

  if (bytes.length !== frames.length * size)
    return yield* failure(
      `Export ${input} gave ${bytes.length} bytes for ${frames.length} frames of ${size}`,
    );

  return { bytes, size };
});

export const writeTriptych = Effect.fnUntraced(function* (
  png: string,
  rawTmp: string,
  preview: Uint8Array,
  exported: Uint8Array,
  width: number,
  height: number,
) {
  const size = width * height * 3;
  const full = new Uint8Array(size * 3);

  full.set(preview, 0);
  full.set(exported, size);

  for (let index = 0; index < size; index++)
    full[size * 2 + index] = Math.min(
      255,
      Math.abs((preview[index] ?? 0) - (exported[index] ?? 0)) * 4,
    );

  yield* Effect.flatMap(FileSystem.FileSystem, (fs) => fs.writeFile(rawTmp, full));
  yield* ffmpeg([
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-s",
    `${width * 3}x${height}`,
    "-i",
    rawTmp,
    "-frames:v",
    "1",
    "-update",
    "1",
    png,
  ]);
});

export const exportCase = Effect.fnUntraced(function* (spec: ParityCase, rawDir: string) {
  const ws = yield* Workspace;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  yield* Console.log(`[${spec.name}] media + export`);

  const item = yield* createItem({ title: spec.title, id: spec.name });

  for (const name of spec.media) yield* generateMedia(yield* ws.abs(`${item.dir}/${name}`), name);

  const revision = yield* saveFilm(item, spec.film, undefined);
  const plan = yield* exportPlan(item, revision);
  const exported = yield* exportComposition(item, plan, () => Effect.void);
  const exportAbs = yield* ws.abs(exported.output);
  const caseRawDir = path.join(rawDir, spec.name);

  yield* fs.makeDirectory(caseRawDir, { recursive: true });

  const frames = [...spec.frames].toSorted((a, b) => a - b);

  const exportRaw =
    frames.length === 0
      ? undefined
      : yield* extractFrames(
          exportAbs,
          frames,
          spec.film.width,
          spec.film.height,
          path.join(caseRawDir, "export.raw"),
        );

  return {
    spec,
    itemId: item.id,
    exportAbs,
    caseRawDir,
    frames,
    exportRaw,
  } satisfies ExportedCase;
});
