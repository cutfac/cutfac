import {
  frameAt,
  pictureAt,
  secondsAt,
  sourceAt,
  timeline,
  totalFrames,
  type FrameRate,
  type Track,
} from "../src/core/composition.ts";
import { sourceFpsFor, type ParityCase } from "./render-parity-cases.ts";
import type { PlaybackSpec } from "./render-parity-playback.ts";

export type PlaybackExpectation = PlaybackSpec;

export const sourceFrameAt = (fps: FrameRate, track: Track, local: number) => {
  const sourceFps = sourceFpsFor(track.src, fps);
  const seconds = secondsAt(fps, pictureAt(track, local));

  return Math.max(0, Math.floor(seconds * (sourceFps.num / sourceFps.den) + 1e-6));
};

export function playbackExpectation(
  spec: Pick<ParityCase, "film" | "overlayModulus">,
): PlaybackExpectation {
  const { film } = spec;
  const shots = timeline(film);
  const rate = film.fps.num / film.fps.den;
  const total = totalFrames(film);

  const shotAt = (clockSeconds: number) => {
    const frame = Math.min(total - 1, Math.max(0, frameAt(film.fps, clockSeconds)));

    return shots.find((shot) => frame >= shot.from && frame < shot.until) ?? shots.at(-1);
  };

  const trackFps = (src: string): FrameRate => sourceFpsFor(src, film.fps);

  const expectation: PlaybackExpectation = {
    filmFrames: total,
    fpsNum: film.fps.num,
    fpsDen: film.fps.den,
    expectedSource: (clockSeconds) => {
      const shot = shotAt(clockSeconds);
      const track = shot?.scene.video;

      if (shot === undefined || track === undefined) return null;

      const local = Math.min(
        Math.max(0, clockSeconds * rate - shot.from),
        shot.until - 1 - shot.from,
      );

      return sourceFrameAt(film.fps, track, local);
    },
    filmFrameOfSource: (source, clockSeconds) => {
      const shot = shotAt(clockSeconds);
      const track = shot?.scene.video;

      if (shot === undefined || track === undefined) return null;

      const sourceFps = trackFps(track.src);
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
