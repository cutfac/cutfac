import { useSyncExternalStore } from "react";

import { positionAfter } from "../../../src/core/clipSelection.ts";
import type { Composition } from "../../../src/core/composition.ts";
import { cancelCause, markCause } from "./paint-timing.ts";

export interface ScrubDisplay {
  show(time: number): boolean;
  seek(time: number): boolean;
  prefetch?(time: number): void;
  release(): void;
}

// Chromium truncates native seeks to microseconds and can show the previous frame at a cut.
export function seekVideo(video: HTMLVideoElement, time: number) {
  const inside = time > 0 ? time + 0.00001 : 0;
  const at = Number.isFinite(video.duration) ? Math.min(video.duration, inside) : inside;

  if (Math.abs(video.currentTime - at) > 0.000002) video.currentTime = at;
}

export interface PlayerState {
  readonly time: number;
  readonly duration: number;
  /** Once the first frame is available or the file failed, other media work can start. */
  readonly settledSrc: string | undefined;
  readonly paused: boolean;
  readonly muted: boolean;
  /** Width over height of the frame, once the video's metadata has loaded. */
  readonly ratio: number | undefined;
}

/** A stretch of the video that plays over and over, so a selection can be watched as a whole. */
export interface Loop {
  readonly start: number;
  readonly end: number;
}

/** Where a reloaded file picks up: agents rewrite media in place, and the playhead should stay. */
interface Resume {
  readonly path: string;
  readonly time: number;
}

const INITIAL: PlayerState = {
  time: 0,
  duration: 0,
  settledSrc: undefined,
  paused: true,
  muted: false,
  ratio: undefined,
};

/** The file a URL points at, without the `?v=` that busts the cache after an agent rewrites it. */
const pathOf = (url: string) => url.split("?")[0] ?? url;

const clamp = (value: number, max: number) => Math.min(Math.max(0, value), max);

/**
 * The editor's one `<video>`, as a store the stage, timeline and transport all read. While it
 * plays, the time is read every animation frame so the playhead moves smoothly and a loop
 * wraps on time instead of at the next `timeupdate`.
 */
export class Player {
  #strip: ((slot: number) => HTMLImageElement | undefined) | undefined;
  #video: HTMLVideoElement | undefined;
  #state = INITIAL;
  #loop: Loop | undefined;
  #frame = 0;
  #composition = false;
  #scrubbing = false;
  #preview = false;
  #display: ScrubDisplay | undefined;
  #prepare: ((time: number) => void) | undefined;
  #audioTime: (() => number | undefined) | undefined;
  #origin = 0;
  #period = 0;
  #resume: Resume | undefined;
  /** A time to jump to once the next file loads, for a jump that also switches the file. */
  #cue: number | undefined;
  /** Whether to play the next file once it loads, as a finished render's does. */
  #playOnLoad = false;
  /** Kept here so a muted editor stays muted when an agent's render swaps the file. */
  #muted = false;
  readonly #listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);

    return () => {
      this.#listeners.delete(listener);
    };
  };

  getState = () => this.#state;

  restore(time: number, muted: boolean) {
    this.#muted = muted;
    this.seekOnLoad(time);
    this.#set({ ...INITIAL, time, muted });
  }

  get position() {
    return this.#cue ?? this.#state.time;
  }

  /** Ref callback for the `<video>`; returns the cleanup React runs when it unmounts. */
  attach = (video: HTMLVideoElement | null, display?: ScrubDisplay) => {
    if (video === null) return undefined;

    this.#video = video;
    this.#display = display;
    video.muted = this.#muted;

    const onMetadata = () => {
      const resume = this.#resume;

      if (this.#cue !== undefined) {
        this.seek(clamp(this.#cue, video.duration));
      } else if (resume !== undefined && resume.path === pathOf(video.currentSrc)) {
        this.seek(clamp(resume.time, video.duration));
      }

      this.#cue = undefined;
      this.#resume = undefined;
      this.#read();

      if (this.#playOnLoad) {
        this.#playOnLoad = false;
        this.play();
      }
    };

    const onPlay = () => {
      this.#read();
      this.#tick();
    };

    const onStop = () => {
      if (this.#frame) cancelAnimationFrame(this.#frame);
      this.#read();
    };

    const onTime = () => this.#read();

    const settled = () =>
      this.#set({ ...this.#state, settledSrc: video.getAttribute("src") ?? undefined });

    const reset = () => {
      this.#preview = false;
      this.#read(true);
    };

    reset();

    if (video.readyState >= video.HAVE_CURRENT_DATA || video.error) settled();

    video.addEventListener("loadedmetadata", onMetadata);
    video.addEventListener("loadeddata", settled);
    video.addEventListener("error", settled);
    video.addEventListener("durationchange", onTime);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onStop);
    video.addEventListener("ended", onStop);
    video.addEventListener("timeupdate", onTime);
    video.addEventListener("seeked", onTime);
    video.addEventListener("emptied", reset);
    video.addEventListener("volumechange", onTime);

    return () => {
      if (this.#frame) cancelAnimationFrame(this.#frame);
      this.#resume = { path: pathOf(video.currentSrc), time: this.#state.time };
      video.removeEventListener("loadedmetadata", onMetadata);
      video.removeEventListener("loadeddata", settled);
      video.removeEventListener("error", settled);
      video.removeEventListener("durationchange", onTime);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onStop);
      video.removeEventListener("ended", onStop);
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("seeked", onTime);
      video.removeEventListener("emptied", reset);
      video.removeEventListener("volumechange", onTime);

      if (this.#video === video) {
        this.#video = undefined;
        this.#display = undefined;
        this.#preview = false;
        this.#scrubbing = false;
      }
    };
  };

  attachComposition(audioTime: () => number | undefined, prepare?: (time: number) => void) {
    this.#prepare = prepare;
    this.#composition = true;
    this.#audioTime = audioTime;
    const at = this.#cue ?? this.#state.time;
    this.#cue = undefined;
    this.#set({ ...INITIAL, time: at, muted: this.#muted });

    return () => {
      this.#composition = false;
      this.#scrubbing = false;
      this.#audioTime = undefined;
      this.#prepare = undefined;

      if (this.#frame) cancelAnimationFrame(this.#frame);
    };
  }

  updateComposition(
    duration: number,
    ratio: number,
    period: number,
    edit?: { before: Composition; after: Composition },
  ) {
    this.#period = period;
    const current = this.#state.time;

    const time = clamp(
      this.#cue ?? (edit ? positionAfter(edit.before, edit.after, current) : current),
      duration,
    );

    this.#cue = undefined;
    this.#origin = performance.now() - time * 1000;
    this.#set({ ...this.#state, duration, time, ratio });

    if (this.#playOnLoad) {
      this.#playOnLoad = false;
      this.play();
    }
  }

  play() {
    cancelCause("seek");

    if (this.#composition) {
      const { time, duration } = this.#state;
      const loop = this.#loop;

      const at =
        loop && (time < loop.start || time >= loop.end) ? loop.start : time >= duration ? 0 : time;

      this.#origin = performance.now() - at * 1000;
      this.#set({ ...this.#state, time: at, paused: false });
      this.#tick();

      return;
    }

    const video = this.#video;

    if (video === undefined) return;

    const loop = this.#loop;

    const at = this.#state.time;

    if (this.#preview || (loop && (at < loop.start || at >= loop.end))) {
      this.#preview = false;
      seekVideo(video, loop && (at < loop.start || at >= loop.end) ? loop.start : at);
      this.#display?.release();
    }

    // A pause before playback starts rejects the promise; that is the user's intent, not an error.
    video.play().catch(() => undefined);
  }

  pause() {
    if (this.#composition) {
      if (this.#frame) cancelAnimationFrame(this.#frame);
      this.#set({ ...this.#state, paused: true });
    }

    this.#video?.pause();
  }

  toggle() {
    if (!this.#state.paused) this.pause();
    else this.play();
  }

  toggleMute() {
    this.#muted = !this.#muted;

    this.#set({ ...this.#state, muted: this.#muted });

    if (this.#video !== undefined) this.#video.muted = this.#muted;
  }

  attachStrip(strip: (slot: number) => HTMLImageElement | undefined) {
    this.#strip = strip;

    return () => {
      if (this.#strip === strip) this.#strip = undefined;
    };
  }

  stripFrame = (slot: number) => this.#strip?.(slot);

  get scrubbing() {
    return this.#scrubbing;
  }

  prefetch(time: number) {
    if (!this.#state.paused || this.#scrubbing || this.#state.time === time) return;

    if (this.#composition) this.#prepare?.(time);
    else this.#display?.prefetch?.(time);
  }

  scrub(time: number) {
    this.#scrubbing = this.#composition || this.#display !== undefined;
    this.seek(time);
  }

  endScrub() {
    if (!this.#scrubbing) return;
    this.#scrubbing = false;

    if (this.#display) this.seek(this.#state.time);

    for (const listener of this.#listeners) listener();
  }

  /** Move the playhead now; the state follows at once so scrubbing feels direct. */
  seek(time: number) {
    if (this.#composition) {
      const at = clamp(time, this.#state.duration);

      if (this.#state.paused && !this.#scrubbing && at !== this.#state.time) markCause("seek");
      this.#origin = performance.now() - at * 1000;
      this.#set({ ...this.#state, time: at });

      return;
    }

    const video = this.#video;

    if (video === undefined) return;

    const at = clamp(time, this.#state.duration || video.duration || 0);

    const display = this.#display;
    this.#preview =
      !!display && video.paused && (this.#scrubbing ? display.show(at) : display.seek(at));

    if (!this.#preview) {
      seekVideo(video, at);

      if (!this.#scrubbing) display?.release();
    }

    this.#set({ ...this.#state, time: at });
  }

  /** Jump to `time` in the file about to load, rather than the one showing now, and maybe play it. */
  seekOnLoad(time: number, play = false) {
    this.#cue = time;
    this.#playOnLoad = play;
  }

  /** Play from `time` in the file showing: now if it has loaded, or once it does. */
  playFrom(time: number) {
    if (this.#composition) {
      this.seek(time);
      this.play();

      return;
    }

    const video = this.#video;

    if (video === undefined || video.readyState < HTMLMediaElement.HAVE_METADATA) {
      this.seekOnLoad(time, true);

      return;
    }

    this.seek(time);
    this.play();
  }

  /** Pause and nudge the playhead, for stepping to the exact moment. */
  step(seconds: number) {
    this.pause();
    this.seek(this.#state.time + seconds);
  }

  get loop() {
    return this.#loop;
  }

  setLoop(loop: Loop | undefined) {
    this.#loop = loop;
  }

  #tick(now = performance.now()) {
    if (this.#frame) cancelAnimationFrame(this.#frame);

    if (this.#composition) {
      const { duration } = this.#state;
      const elapsed = (now - this.#origin) / 1000;
      const audio = this.#audioTime?.();

      const drift = audio === undefined ? 0 : audio - elapsed;

      // Media clocks advance in blocks. Keep the display cadence while correcting drift.
      if (Math.abs(drift) > 0.008 && Math.abs(drift) < 0.2) {
        this.#origin -= Math.max(-2, Math.min(2, drift * 140));
      }

      const measured = Math.max(this.#state.time, (now - this.#origin) / 1000);
      const expected = this.#state.time + this.#period;
      // Near one refresh per frame, absorb fractional display jitter without accumulating drift.
      const time = Math.abs(expected - measured) < this.#period / 3 ? expected : measured;
      const loop = this.#loop;

      if (loop && loop.start < duration && time >= Math.min(duration, loop.end)) {
        this.seek(loop.start);
      } else {
        this.#set({ ...this.#state, time: Math.min(time, duration), paused: time >= duration });
      }

      if (!this.#state.paused) this.#frame = requestAnimationFrame((stamp) => this.#tick(stamp));

      return;
    }

    this.#read();

    if (this.#video?.paused === false) {
      this.#frame = requestAnimationFrame(() => this.#tick());
    }
  }

  /** Copy the element's state, wrapping a playing loop that ran past its end. */
  #read(reset = false) {
    const video = this.#video;

    if (video === undefined) return;

    const loop = this.#loop;

    if (loop !== undefined && !video.paused && video.currentTime >= loop.end) {
      seekVideo(video, loop.start);
    }

    const ratio = video.videoHeight > 0 ? video.videoWidth / video.videoHeight : undefined;

    this.#set({
      time:
        this.#preview ||
        this.#scrubbing ||
        (video.paused && Math.abs(video.currentTime - this.#state.time) < 0.00002)
          ? this.#state.time
          : video.currentTime,
      settledSrc: reset ? undefined : this.#state.settledSrc,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      paused: video.paused,
      muted: video.muted,
      ratio,
    });
  }

  #set(next: PlayerState) {
    const prev = this.#state;

    if (
      prev.time === next.time &&
      prev.duration === next.duration &&
      prev.settledSrc === next.settledSrc &&
      prev.paused === next.paused &&
      prev.muted === next.muted &&
      prev.ratio === next.ratio
    ) {
      return;
    }

    this.#state = next;

    for (const listener of this.#listeners) listener();
  }
}

/**
 * Read one value from the player. `select` must return a primitive, so a component re-renders
 * only when that value changes rather than on every frame.
 */
export function usePlayer<T extends number | boolean | undefined>(
  player: Player,
  select: (state: PlayerState) => T,
): T {
  return useSyncExternalStore(player.subscribe, () => select(player.getState()));
}

export function useWaitingForFrame(player: Player, src: string | undefined) {
  return usePlayer(player, (state) => src !== undefined && state.settledSrc !== src);
}
