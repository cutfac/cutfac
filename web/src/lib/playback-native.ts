import {
  frameAt,
  pictureAt,
  secondsAt,
  type FrameRate,
  type Shot,
} from "../../../src/core/composition.ts";
import { ExactFrameRing } from "./playback-frames.ts";

const matches = (timestamp: number, time: number) =>
  Math.abs(timestamp - Math.round(time * 1_000_000)) <= 1;

export class NativePlayback {
  readonly #frames = new ExactFrameRing<VideoFrame>(2);
  readonly #failedSource = new WeakMap<HTMLVideoElement, string>();
  #sameRate = false;
  #active: { shot: Shot; element: HTMLVideoElement; fps: FrameRate; source: string } | undefined;

  bind(shot: Shot | undefined, element: HTMLVideoElement, fps: FrameRate) {
    const track = shot?.scene.video;

    if (!shot || !track) {
      if (this.#active) this.clear();

      return;
    }

    const source = element.currentSrc;

    if (
      this.#active?.shot === shot &&
      this.#active.element === element &&
      this.#active.source === source
    )
      return;
    this.clear();

    if (
      (track.speed ?? 1) === 1 &&
      typeof VideoFrame !== "undefined" &&
      this.#failedSource.get(element) !== source &&
      element.videoWidth * element.videoHeight <= 1920 * 1088
    )
      this.#active = { shot, element, fps, source };
  }

  clear() {
    this.#active = undefined;
    this.#sameRate = false;
    this.#frames.clear();
  }

  at(time: number) {
    if (!this.#sameRate || !this.#active || this.#active.source !== this.#active.element.currentSrc)
      return undefined;
    const frame = this.#frames.at(time);

    return frame && matches(frame.timestamp, time) ? frame : undefined;
  }

  missed(time: number) {
    return this.#sameRate && !this.at(time);
  }

  hold = (previous: number, time: number) => {
    if (!this.#active) return false;
    const { shot, element, fps } = this.#active;
    const index = frameAt(fps, time);

    if (
      index < shot.from ||
      index >= shot.until ||
      this.#active.source !== element.currentSrc ||
      element.paused ||
      element.seeking ||
      element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
    )
      return false;

    const source = pictureAt(shot.scene.video, index - shot.from);
    const target = secondsAt(fps, source);

    // Chromium can advance the drawable picture before its video-frame callback.
    // Retain the actual picture and its PTS together, including on intervening refreshes.
    this.#frames.trim(target);

    try {
      const picture = new VideoFrame(element);
      const { timestamp, duration } = picture;
      const last = this.#frames.newestMicros;
      const gap = last === undefined ? 0 : timestamp - last;
      // Duration can identify the rate on the first picture after a cut. Otherwise
      // wait for two distinct timestamps: slower sources legitimately repeat pictures.
      const spacing = duration !== null && duration > 0 ? duration : gap;

      if (spacing !== 0) this.#sameRate = matches(spacing, secondsAt(fps, 1));
      this.#frames.add(picture);

      // Wait only if another refresh fits in this frame. Never move the wall/audio origin.
      return (
        this.#sameRate &&
        frameAt(fps, previous) === index - 1 &&
        time - previous < secondsAt(fps, 2 / 3) &&
        matches(timestamp, secondsAt(fps, source - 1)) &&
        !this.at(target)
      );
    } catch {
      this.#failedSource.set(element, element.currentSrc);
      this.clear();

      return false;
    }
  };
}
