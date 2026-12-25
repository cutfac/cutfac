import { secondsAt, sourceAt, type Shot } from "../../../src/core/composition.ts";
import type { Clip, LiveFilm } from "./composition-clip.ts";
import { ExactFrameRing } from "./playback-frames.ts";
import { MAX_FRAME_BYTES } from "./playback-protocol.ts";
import { seekVideo } from "./player.ts";

const feeds = new Set<ComparisonNative>();

function adjustRate(element: HTMLVideoElement, speed: number, lag: number, lead: number) {
  let correction = 0;

  if (lag > 0.5) correction = lag > 1.5 ? 1.5 : 0.75;
  else if (lead < 0.45) correction = 0.2;
  else if (lead > 1.5) correction = lead > 2 ? -0.5 : -0.15;

  const rate = Math.max(0.25, Math.min(4, speed * (1 + correction)));

  if (element.playbackRate !== rate) element.playbackRate = rate;
}

/** A muted picture track runs just ahead of the clock. Only the captured PTS selects a picture. */
export class ComparisonNative {
  readonly #frames = new ExactFrameRing<VideoFrame>(2, 2 * MAX_FRAME_BYTES);
  #shot: Shot | undefined;
  #last = -1;
  #expires = 0;
  #phase: "loading" | "sampling" | "matched" = "loading";
  #misses = 0;
  #offGrid: number | undefined;
  mismatch = false;
  #seekAt: number | undefined;
  #seekCost = 0;
  #failure: "timeout" | "error" | undefined;

  #stop(reason: "timeout" | "error") {
    this.#failure = reason;
    this.mismatch ||= reason === "timeout";
    this.#frames.clear();
    feeds.delete(this);

    return false;
  }

  at(time: number) {
    const frame = this.#frames.at(time);

    if (!frame) return undefined;
    const { timestamp, duration } = frame;
    const target = time * 1_000_000;

    if (Math.abs(timestamp - Math.round(target)) <= 1) return frame;

    // In this two-picture ring the only possible successor is the newest capture.
    // A duration alone cannot prove coverage across a skipped picture.
    const next = this.#frames.newestMicros;
    const gap = this.#frames.gapMicros;

    if (duration === null || !(duration > 0) || next === undefined) return undefined;

    if (gap !== undefined && gap < next) return undefined;

    const end = timestamp + duration;

    return timestamp < target && target < Math.min(end, next) - 1 && Math.abs(end - next) <= 1
      ? frame
      : undefined;
  }

  sync(clip: Clip, doc: LiveFilm, shot: Shot, local: number, target: number, url: string) {
    const track = shot.scene.video;

    if (!track || typeof VideoFrame === "undefined") return false;
    const now = performance.now();
    const { fps } = doc.film;
    const period = secondsAt(fps, 1);
    const speed = track.speed ?? 1;
    const step = period * Math.ceil(speed);
    const element = clip.element;

    if (this.#shot !== shot || (this.#failure === "timeout" && target < this.#last)) this.clear();

    if (this.#failure) {
      this.#last = target;

      return false;
    }

    const start = !feeds.has(this);

    if (start) {
      if (feeds.size >= 3) return false;
      feeds.add(this);
      this.#shot = shot;
      this.#seekCost = period * 1.5;
    }

    const { videoWidth, videoHeight } = element;

    if (
      clip.url === url &&
      element.currentSrc === element.src &&
      (Math.max(videoWidth, videoHeight) > 3840 || Math.min(videoWidth, videoHeight) > 2160)
    )
      return this.#stop("error");

    const moved = target !== this.#last;

    const jump = start
      ? !clip.positioned(url, target)
      : target < this.#last || target - this.#last > Math.max(0.18, step + 1e-7);

    this.#last = target;

    if (start || (jump && this.#phase === "matched")) {
      this.#phase = "loading";
      this.#expires = now + 1500;
    }

    if (jump) {
      this.#frames.clear();
      this.#offGrid = undefined;
      this.#misses = 0;
      this.#seekAt = now;
    }

    this.#frames.trim(target);

    const source = local * speed + secondsAt(fps, sourceAt(track, 0));
    const preroll = start ? period * 2.25 : Math.min(period * 1.5, this.#seekCost);
    const lead = Math.min(0.11, period + (jump ? preroll : 0));
    const ahead = local + lead / speed;

    // Clip's 180 ms jump guard would seek a running low-rate feed at every film tick.
    const running =
      step > 0.18 && !start && !jump && !element.paused && element.muted && clip.url === url;

    const drawable = running
      ? element.currentSrc === element.src &&
        element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
      : clip.sync(doc, track, ahead, false, true, "clock");

    // Replace a still-pending paused seek instead of starting a full load behind the clock.
    if (jump) seekVideo(element, source + lead);

    if (drawable && !element.seeking && element.videoWidth && element.videoHeight) {
      try {
        const frame = new VideoFrame(element);

        if (frame.codedWidth * frame.codedHeight * 4 > MAX_FRAME_BYTES) {
          frame.close();

          return this.#stop("error");
        }

        const pts = frame.timestamp;
        const lag = (target - pts / 1_000_000) / period;
        this.#frames.add(frame);

        const hit = this.at(target);

        if (hit || this.#phase === "loading") {
          this.#expires = now + Math.max(500, period * 1500);
          this.#phase = hit ? "matched" : "sampling";
          this.#misses = 0;
        } else if (moved && this.#seekAt === undefined) {
          this.#misses++;

          if (this.#misses >= 5) this.mismatch = true;
        }

        if (!hit && !this.mismatch) {
          const spacing = period * 1_000_000;
          const nearest = Math.round(Math.round(pts / spacing) * spacing);

          if (Math.abs(pts - nearest) > 1) {
            this.mismatch = this.#offGrid !== undefined && this.#offGrid !== pts;
            this.#offGrid = pts;
          }
        }

        // A second cold seek is only worthwhile when the lost ground exceeds its measured cost.
        if (this.#seekAt !== undefined) this.#seekCost = ((now - this.#seekAt) * speed) / 1000;

        if (this.#seekAt !== undefined && lag > 1.5 && lag * period > this.#seekCost)
          seekVideo(element, source + Math.min(0.12, period + this.#seekCost));
        else
          adjustRate(element, speed, lag, (element.currentTime - source) / Math.min(period, 0.11));
        this.#seekAt = undefined;
      } catch {
        return this.#stop("error");
      }
    }

    if (clip.failed) return this.#stop("error");

    if (now >= this.#expires) return this.#stop("timeout");

    return true;
  }

  clear() {
    feeds.delete(this);
    this.#frames.clear();
    this.#shot = undefined;
    this.#seekAt = undefined;
    this.#last = -1;
    this.#phase = "loading";
    this.#misses = 0;
    this.#failure = undefined;
    this.#offGrid = undefined;
    this.mismatch = false;
  }
}
