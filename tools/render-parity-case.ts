import { Console, Effect, FileSystem, Path, Result } from "effect";

import {
  frameAt,
  layerBounds,
  pictureAt,
  placement,
  secondsAt,
  sourceAt,
  timeline,
  totalFrames,
  type Track,
} from "../src/core/composition.ts";
import { analyzeAudioFile } from "./render-parity-audio.ts";
import type { ParityBrowser, PreviewFrame } from "./render-parity-browser.ts";
import { sourceFpsFor, type OverlaySpec, type ParityCase } from "./render-parity-cases.ts";
import { failure } from "./render-parity-error.ts";
import { decodePng, exportCase, writeTriptych } from "./render-parity-export.ts";
import {
  analyzePlayback,
  decodeBarcode,
  decodeBoxLeft,
  imageStats,
} from "./render-parity-metrics.ts";
import {
  formatNumber,
  type AudioRow,
  type CaseResult,
  type FrameRow,
  type PlaybackRow,
} from "./render-parity-report.ts";

const decodeOverlay = (
  overlay: OverlaySpec | undefined,
  bytes: Uint8Array,
  width: number,
  height: number,
) => {
  if (overlay === undefined) return null;

  const x = decodeBoxLeft(bytes, width, height, overlay.row, overlay.color);

  return x === null ? null : x / overlay.scale;
};

export const runCase = Effect.fnUntraced(function* (
  spec: ParityCase,
  browser: ParityBrowser | undefined,
  rawDir: string,
  resultsDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const exported = yield* exportCase(spec, rawDir);
  const { exportAbs, caseRawDir, frames } = exported;
  const width = spec.film.width;
  const height = spec.film.height;
  const shots = timeline(spec.film);
  const previewFrames = new Map<number, PreviewFrame>();

  if (browser !== undefined && frames.length > 0) {
    for (const preview of yield* browser.frames(exported.itemId, frames, caseRawDir))
      previewFrames.set(preview.frame, preview);
  }

  if (frames.length > 0 && exported.exportRaw === undefined)
    return yield* failure(`Export frames for ${spec.name} were not extracted`);

  const exportRaw = exported.exportRaw;
  const frameRows: FrameRow[] = [];

  for (const [index, frame] of frames.entries()) {
    const shot = shots.find((entry) => frame >= entry.from && frame < entry.until);

    if (shot === undefined) return yield* failure(`Frame ${frame} is outside ${spec.name}`);

    const local = frame - shot.from;
    const hasVideo = shot.scene.video !== undefined;
    const sourceExpected = shot.scene.video ? pictureAt(shot.scene.video, local) : null;
    let overlayExpected: number | null = null;
    let overlayUnit = "";

    if (spec.overlay !== undefined) {
      const layerId = spec.overlay.layerId(frame);
      const layer = shot.scene.layers.find((entry) => entry.id === layerId);

      if (layer === undefined) return yield* failure(`Layer ${layerId} missing in ${spec.name}`);

      overlayExpected =
        layerBounds(layer, placement(layer, shot.scene.frames), local, width).x /
        spec.overlay.scale;
      overlayUnit = spec.overlay.unit;
    }

    if (exportRaw === undefined) return yield* failure(`Missing export frames for ${spec.name}`);

    const exportBytes = exportRaw.bytes.subarray(
      index * exportRaw.size,
      (index + 1) * exportRaw.size,
    );

    const sourceExport = hasVideo ? decodeBarcode(exportBytes, width, height) : null;
    const overlayExport = decodeOverlay(spec.overlay, exportBytes, width, height);
    const preview = previewFrames.get(frame);

    if (browser === undefined || preview === undefined) {
      frameRows.push({
        caseName: spec.name,
        frame,
        width,
        height,
        stats: null,
        sourcePreview: null,
        sourceExport,
        sourceExpected,
        overlayPreview: null,
        overlayExport,
        overlayExpected,
        overlayUnit,
        kind: browser === undefined ? "skipped" : "missing",
        ms: null,
        pass: "skipped",
        problems: browser === undefined ? [] : ["no-preview-frame"],
        triptych: "",
      });
      continue;
    }

    const previewBytes = yield* decodePng(
      preview.png,
      path.join(caseRawDir, `preview-${frame}.raw`),
      width,
      height,
    );

    const stats = imageStats(exportBytes, previewBytes, width, height);
    const sourcePreview = hasVideo ? decodeBarcode(previewBytes, width, height) : null;
    const overlayPreview = decodeOverlay(spec.overlay, previewBytes, width, height);
    const problems: string[] = [];

    if (sourceExpected !== null && sourcePreview !== sourceExport) problems.push("sourceMismatch");

    if (!spec.hdr) {
      if (stats.psnr < 35) problems.push(`psnr=${formatNumber(stats.psnr, 2)}`);

      if (stats.ssim < 0.97) problems.push(`ssim=${formatNumber(stats.ssim, 4)}`);
    }

    const pass = problems.length === 0;
    let triptych = "";

    if (!pass) {
      triptych = `diffs/${spec.name}-${frame}.png`;
      yield* writeTriptych(
        path.join(resultsDir, triptych),
        path.join(caseRawDir, `triptych-${frame}.raw`),
        previewBytes,
        exportBytes,
        width,
        height,
      );
    }

    frameRows.push({
      caseName: spec.name,
      frame,
      width,
      height,
      stats,
      sourcePreview,
      sourceExport,
      sourceExpected,
      overlayPreview,
      overlayExport,
      overlayExpected,
      overlayUnit,
      kind: preview.kind,
      ms: preview.ms,
      pass,
      problems,
      triptych,
    });
  }

  let playbackRow: PlaybackRow | undefined;
  let audioRow: AudioRow | undefined;

  if (browser !== undefined && spec.playback !== undefined) {
    yield* Console.log(`[${spec.name}] playback ${spec.playback.seconds}s`);

    const played = yield* Effect.result(
      browser.play(exported.itemId, spec.playback.seconds, caseRawDir),
    );

    if (Result.isFailure(played)) {
      yield* Console.error(`[${spec.name}] playback failed: ${played.failure.message}`);
      playbackRow = {
        caseName: spec.name,
        samples: 0,
        seconds: spec.playback.seconds,
        rafHz: 0,
        measuredRafHz: Number.NaN,
        analysis: analyzePlayback([], playbackExpectation(spec)),
        callbacks: 0,
        callbackElements: 0,
        callbackMediaSpan: Number.NaN,
        callbackMaxPresented: 0,
        pass: false,
        problems: [`playback: ${played.failure.message}`],
      };
    } else {
      const playback = played.success;

      yield* fs.writeFileString(
        path.join(caseRawDir, "samples.csv"),
        `t,clock,source,overlay,flash,overlayFlash\n${playback.samples
          .map((sample) =>
            [
              sample.t,
              sample.clock,
              sample.source ?? "",
              sample.overlay ?? "",
              sample.flash,
              sample.overlayFlash,
            ].join(","),
          )
          .join("\n")}\n`,
      );

      const analysis = analyzePlayback(playback.samples, playbackExpectation(spec));

      const measuredRafHz =
        playback.samples.length >= 2
          ? (playback.samples.length - 1) /
            (((playback.samples.at(-1)?.t ?? 0) - (playback.samples[0]?.t ?? 0)) / 1000)
          : Number.NaN;

      const problems: string[] = [];

      if (spec.overlayModulus !== undefined) {
        if (analysis.videoOverlay.count === 0) problems.push("no-overlay-samples");
        else if (analysis.videoOverlay.p95 > 0)
          problems.push(`videoOverlayP95=${formatNumber(analysis.videoOverlay.p95, 2)}`);
      }

      playbackRow = {
        caseName: spec.name,
        samples: playback.samples.length,
        seconds: spec.playback.seconds,
        rafHz: playback.rafHz,
        measuredRafHz,
        analysis,
        callbacks: playback.callbacks.length,
        callbackElements: new Set(playback.callbacks.map((callback) => callback.element)).size,
        callbackMediaSpan:
          playback.callbacks.length === 0
            ? Number.NaN
            : Math.max(...playback.callbacks.map((callback) => callback.mediaTime)) -
              Math.min(...playback.callbacks.map((callback) => callback.mediaTime)),
        callbackMaxPresented: Math.max(
          0,
          ...playback.callbacks.map((callback) => callback.presentedFrames),
        ),
        pass: problems.length === 0,
        problems,
      };

      const audioProblems: string[] = [];

      const audio = yield* analyzeAudioFile(
        spec,
        exportAbs,
        playback,
        caseRawDir,
        analysis.flashTimes,
        audioProblems,
      );

      audioRow = {
        caseName: spec.name,
        ...audio,
        pass: audioProblems.length === 0,
        problems: audioProblems,
      };
    }
  }

  return { spec, frameRows, playbackRow, audioRow } satisfies CaseResult;
});

export interface PlaybackExpectation {
  readonly filmFrames: number;
  readonly fpsNum: number;
  readonly fpsDen: number;
  readonly expectedSource: (clockSeconds: number) => number | null;
  readonly filmFrameOfSource: (source: number, clockSeconds: number) => number | null;
  readonly unwrapOverlay?: (raw: number, clockFrame: number) => number | null;
}

export function playbackExpectation(spec: ParityCase): PlaybackExpectation {
  const { film } = spec;
  const shots = timeline(film);
  const rate = film.fps.num / film.fps.den;
  const total = totalFrames(film);

  const shotAt = (clockSeconds: number) => {
    const frame = Math.min(total - 1, Math.max(0, frameAt(film.fps, clockSeconds)));

    return shots.find((shot) => frame >= shot.from && frame < shot.until) ?? shots.at(-1);
  };

  const trackFps = (track: Track) => sourceFpsFor(track.src, film.fps);

  const expectation: PlaybackExpectation = {
    filmFrames: total,
    fpsNum: film.fps.num,
    fpsDen: film.fps.den,
    expectedSource: (clockSeconds) => {
      const shot = shotAt(clockSeconds);
      const track = shot?.scene.video;

      if (shot === undefined || track === undefined) return null;

      const sourceFps = trackFps(track);
      const start = secondsAt(film.fps, sourceAt(track, 0));
      const lastLocal = secondsAt(film.fps, shot.until - 1 - shot.from);
      const local = Math.min(Math.max(0, clockSeconds - secondsAt(film.fps, shot.from)), lastLocal);
      const seconds = start + local * (track.speed ?? 1);

      return Math.max(0, Math.floor(seconds * (sourceFps.num / sourceFps.den) + 1e-6));
    },
    filmFrameOfSource: (source, clockSeconds) => {
      const shot = shotAt(clockSeconds);
      const track = shot?.scene.video;

      if (shot === undefined || track === undefined) return null;

      const sourceFps = trackFps(track);
      const sourceSeconds = (source * sourceFps.den) / sourceFps.num;
      const start = secondsAt(film.fps, sourceAt(track, 0));
      const local = (sourceSeconds - start) / (track.speed ?? 1);

      return Math.round(shot.from + local * rate);
    },
  };

  if (spec.overlayModulus === undefined) return expectation;

  const modulus = spec.overlayModulus;

  return {
    ...expectation,
    unwrapOverlay: (raw, clockFrame) => raw + modulus * Math.round((clockFrame - raw) / modulus),
  };
}
