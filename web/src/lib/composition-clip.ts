import {
  secondsAt,
  pictureAt,
  sourceAt,
  type LiveComposition,
  type Track,
} from "../../../src/core/composition.ts";
import { fileUrl, playbackUrl } from "../api/client.ts";
import { PRIME_PLAYBACK_MS, SEEK_FALLBACK_MS } from "./frame-seeker.ts";
import { seekVideo } from "./player.ts";

export interface LiveFilm extends LiveComposition {
  editing?: boolean;
  id: string;
  dir: string;
  /**
   * Which incarnation of the item the film was read from, as `ownerOf` gives it. A save made from
   * it names that incarnation, so an edit begun before a video was replaced under the same id
   * cannot land on the replacement.
   */
  owner?: string;
}

export const sourceUrl = (doc: LiveFilm, file: string) =>
  `${fileUrl(`${doc.dir}/${file}`)}?v=${doc.assets[file]}`;

export class Clip {
  readonly element = document.createElement("video");
  url = "";
  failed = false;
  #position = 0;
  #holding = false;
  #lastCorrection = 0;
  #request = 0;
  #settle: ReturnType<typeof setTimeout> | undefined;
  constructor(ready: () => void) {
    this.element.preload = "auto";
    this.element.playsInline = true;

    const loaded = () => {
      if (this.#drawable()) ready();
    };

    this.element.addEventListener("loadeddata", loaded);
    this.element.addEventListener("seeked", loaded);
    this.element.addEventListener("error", () => {
      const el = this.element;

      if (!this.url || !el.error || (el.currentSrc && el.currentSrc !== el.src)) return;
      this.failed = true;
      ready();
    });
  }

  #drawable() {
    const el = this.element;

    return (
      !!this.url &&
      el.currentSrc === el.src &&
      el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      !el.seeking
    );
  }

  clock(doc: LiveFilm) {
    const el = this.element;

    if (
      !doc.film.music ||
      el.paused ||
      el.ended ||
      !this.#drawable() ||
      el.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
    )
      return;

    return el.currentTime - secondsAt(doc.film.fps, doc.film.music.offset ?? 0);
  }

  positioned(url: string, time: number) {
    const el = this.element;

    const at = Number.isFinite(el.duration)
      ? Math.min(time, Math.max(0, el.duration - 0.0001))
      : time;

    return (
      url === this.url &&
      el.paused &&
      this.#drawable() &&
      !this.#holding &&
      Math.abs(this.#position - at) < 0.00001 &&
      Math.abs(el.currentTime - at) <= 0.00002
    );
  }

  sync(
    doc: LiveFilm,
    track: Track | undefined,
    time: number,
    paused: boolean,
    muted: boolean,
    mode: "track" | "clock" | "scrub" | "thumbnail" | "pending" | "still" = "track",
  ) {
    const el = this.element;
    const request = ++this.#request;

    clearTimeout(this.#settle);
    this.#settle = undefined;

    if (!track) {
      if (this.url) this.release();

      return true;
    }

    const url = playbackUrl(sourceUrl(doc, track.src));
    const speed = track.speed ?? 1;
    const { fps } = doc.film;

    const at = paused
      ? secondsAt(fps, pictureAt(track, (time * fps.num) / fps.den))
      : time * speed + secondsAt(fps, sourceAt(track, 0));

    if (url !== this.url) {
      this.failed = false;
      this.#holding = false;
      this.url = url;

      if (!url.startsWith("/")) el.crossOrigin = "anonymous";
      el.src = url;
      this.#position = at;
      this.#lastCorrection = performance.now();

      if (mode !== "still" && mode !== "pending") seekVideo(el, at);
    }

    if (el.defaultPlaybackRate !== speed || (el.paused && el.playbackRate !== speed)) {
      el.defaultPlaybackRate = speed;
      el.playbackRate = speed;
    }

    const quiet = muted || track.volume === 0;

    if (el.muted !== quiet) el.muted = quiet;

    if (el.preservesPitch === quiet) el.preservesPitch = !quiet;

    if (el.volume !== (track.volume ?? 1)) el.volume = track.volume ?? 1;

    if (this.failed) return false;

    const next = Number.isFinite(el.duration)
      ? Math.min(at, Math.max(0, el.duration - 0.0001))
      : at;

    if (mode === "pending" || mode === "still") {
      if (!el.paused) el.pause();
      this.#holding = Math.abs(el.currentTime - next) > 0.00002;

      if (this.#holding)
        this.#settle = setTimeout(
          () => {
            if (request !== this.#request) return;
            this.#position = next;
            this.#holding = false;
            seekVideo(el, next);
          },
          mode === "pending" ? SEEK_FALLBACK_MS : PRIME_PLAYBACK_MS,
        );
      else this.#position = next;

      return false;
    }

    if (paused && el.seeking) {
      if (!el.paused) el.pause();

      return false;
    }

    const drift = next - el.currentTime;
    const jump = this.#holding || Math.abs(this.#position - next) > 0.18;
    const now = performance.now();
    const threshold = secondsAt(doc.film.fps, 1);

    if (
      paused
        ? this.#holding ||
          !el.paused ||
          Math.abs(this.#position - next) > 0.00001 ||
          Math.abs(drift) > 0.00002
        : jump || (!el.seeking && Math.abs(drift) > 0.2 && now - this.#lastCorrection > 250)
    ) {
      if (mode === "thumbnail") {
        this.#settle = setTimeout(() => {
          if (request === this.#request) this.sync(doc, track, time, true, muted);
        }, 65);

        return false;
      }

      this.#holding = false;
      this.#lastCorrection = now;

      if (mode === "scrub" && paused && Math.abs(drift) < 0.75 && this.#drawable()) {
        // Show the nearest decoded picture during a drag. Only the newest target gets a seek.
        this.#position = next;
        queueMicrotask(() => {
          if (request === this.#request && el.paused) seekVideo(el, next);
        });

        return true;
      }

      seekVideo(el, next);
    } else if (mode !== "clock" && !paused && this.#drawable()) {
      const correction =
        Math.abs(drift) > threshold * 0.65
          ? Math.sign(drift) * (Math.abs(drift) > 0.04 ? 0.12 : 0.045)
          : 0;

      const rate = Math.min(4, Math.max(0.25, speed * (1 + correction)));

      if (el.playbackRate !== rate) el.playbackRate = rate;
    }

    this.#position = next;

    if (paused || at >= el.duration) {
      if (!el.paused) el.pause();
    } else if (el.paused) {
      // The media error event reports a failed source. A policy or pause can reject play().
      void el.play().catch(() => undefined);
    }

    return paused ? this.positioned(url, next) : this.#drawable();
  }

  release() {
    this.#request++;
    clearTimeout(this.#settle);
    this.#settle = undefined;
    this.url = "";
    this.#holding = false;
    this.failed = false;
    this.element.pause();
    this.element.playbackRate = 1;
    this.element.removeAttribute("src");
    this.element.load();
  }
}
