import {
  pictureAt,
  secondsAt,
  timeline,
  totalFrames,
  type Composition,
} from "../../../src/core/composition.ts";
import { PREVIEW_FRAMES } from "../../../src/core/videoPreviewSchema.ts";
import type { TimelineWindow } from "./timeline-window.ts";

export type Samples = {
  readonly samples: readonly ({ readonly src: string; readonly time: number } | undefined)[];
};

export function clipFrames(
  film: Composition,
  source: (file: string) => string,
  zoom?: TimelineWindow,
): Samples {
  const shots = timeline(film);
  const rate = film.fps.num / film.fps.den;
  const first = zoom ? zoom.start * rate : 0;
  const last = zoom ? zoom.end * rate : totalFrames(film);
  let index = 0;

  const samples = Array.from({ length: PREVIEW_FRAMES }, (_, slot) => {
    const frame = Math.floor(first + ((slot + 0.5) / PREVIEW_FRAMES) * (last - first) + 1e-7);

    while (index < shots.length && frame >= shots[index]!.until) index++;

    const shot = shots[index];
    const video = shot?.scene.video;

    if (!shot || !video) return;

    return {
      src: source(video.src),
      time: secondsAt(film.fps, pictureAt(video, frame - shot.from)),
    };
  });

  return { samples };
}
