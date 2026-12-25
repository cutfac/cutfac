import { positionAfter } from "../../../src/core/clipSelection.ts";
import type { Composition } from "../../../src/core/composition.ts";
import { cancelCause, markCause } from "./paint-timing.ts";
import { originAt, playbackStart, stepClock } from "./playerClock.ts";
import {
  INITIAL,
  clamp,
  type Loop,
  type PlayerState,
  type Resume,
  type ScrubDisplay,
} from "./playerState.ts";
import { bindVideo, pathOf, readVideoState, seekVideo } from "./playerVideo.ts";

export type { Loop, PlayerState, ScrubDisplay } from "./playerState.ts";

export { usePlayer, useWaitingForFrame } from "./playerHooks.ts";

export { seekVideo } from "./playerVideo.ts";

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
  #comparison: readonly Player[] | undefined;
  #scrubbing = false;
  #preview = false;
  #display: ScrubDisplay | undefined;
  #prepare: ((time: number) => void) | undefined;
  #audioTime: (() => number | undefined) | undefined;
  #holdPicture: ((previous: number, time: number) => boolean) | undefined;
  #origin = 0;
  #period = 0;
  #resume: Resume | undefined;
  /** A time to jump to once the next file loads, for a jump that also switches the file. */
  #cue: number | undefined;
  #cueSrc: string | undefined;
  /** Whether to play the next file once it loads, as a finished render's does. */
  #playOnLoad = false;
  /** Whether the last preview to detach was a composition, so a remount keeps its play state. */
  #compositionDetached = false;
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

  #cancelFrame() {
    if (this.#frame) cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }

  #resetComposition() {
    this.#compositionDetached = false;

    if (this.#comparison) this.#cancelFrame();
    this.#comparison = undefined;
  }

  restore(time: number, muted: boolean) {
    this.#resetComposition();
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

    this.#resetComposition();
    this.#video = video;
    this.#display = display;
    video.muted = this.#muted;

    const onMetadata = () => {
      const resume = this.#resume;
      this.#resume = undefined;

      const mismatch = this.#cueSrc !== undefined && this.#cueSrc !== video.getAttribute("src");
      const cue = mismatch ? undefined : this.#cue;
      const play = !mismatch && this.#playOnLoad;

      if (!mismatch) this.#clearCue();

      if (cue !== undefined) {
        this.seek(clamp(cue, video.duration));
      } else if (resume !== undefined && resume.path === pathOf(video.currentSrc)) {
        this.seek(clamp(resume.time, video.duration));
      }

      this.#read();

      if (play) this.play();
    };

    const onPlay = () => {
      this.#read();
      this.#tick();
    };

    const onStop = () => {
      this.#cancelFrame();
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

    const unbind = bindVideo(video, {
      metadata: onMetadata,
      data: settled,
      error: settled,
      time: onTime,
      play: onPlay,
      stop: onStop,
      reset,
    });

    return () => {
      this.#cancelFrame();
      this.#resume = { path: pathOf(video.currentSrc), time: this.#state.time };
      unbind();

      if (this.#video === video) {
        this.#video = undefined;
        this.#display = undefined;
        this.#preview = false;
        this.#scrubbing = false;
      }
    };
  };

  attachComposition(
    audioTime: () => number | undefined,
    prepare?: (time: number) => void,
    holdPicture?: (previous: number, time: number) => boolean,
  ) {
    this.#prepare = prepare;
    this.#holdPicture = holdPicture;
    this.#composition = true;
    this.#audioTime = audioTime;
    const at = this.#takeCompositionCue() ?? this.#state.time;
    const previous = this.#compositionDetached ? this.#state : INITIAL;
    this.#compositionDetached = false;

    if (this.#comparison && at !== this.#state.time) this.#origin = originAt(performance.now(), at);
    this.#set({ ...previous, time: at, muted: this.#muted });

    return () => {
      this.#composition = false;
      this.#cancelFrame();
      this.#scrubbing = false;
      this.#audioTime = undefined;
      this.#holdPicture = undefined;
      this.#prepare = undefined;
      this.#compositionDetached = true;
      queueMicrotask(() => {
        if (this.#compositionDetached) this.#resetComposition();
      });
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
      this.#takeCompositionCue() ??
        (edit ? positionAfter(edit.before, edit.after, current) : current),
      duration,
    );

    if (!this.#comparison || current !== time) this.#origin = originAt(performance.now(), time);
    this.#set({ ...this.#state, duration, time, ratio });

    if (this.#cueSrc === undefined && this.#playOnLoad) {
      this.#playOnLoad = false;
      this.play();
    } else if (!this.#state.paused && this.#frame === 0) {
      if (!this.#comparison) this.play();
      else if (this.#composition) this.#frame = requestAnimationFrame(this.#tick);
    }
  }

  play() {
    this.#comparison = undefined;
    cancelCause("seek");

    if (this.#composition) {
      const { time, duration } = this.#state;
      const at = playbackStart(time, duration, this.#loop);

      this.#origin = originAt(performance.now(), at);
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

  get comparison() {
    return this.#comparison && { players: this.#comparison, origin: this.#origin };
  }

  /** Start on a clock shared with other panes: wall time from `epoch`, never slaved to audio. */
  playComparison(epoch: number, players: readonly Player[] = [this]) {
    if (!this.#composition || !this.#state.paused) return;
    this.#comparison = players;
    cancelCause("seek");
    const { time, duration } = this.#state;
    const at = playbackStart(time, duration, this.#loop);
    this.#origin = originAt(epoch, at);
    this.#frame = requestAnimationFrame(this.#tick);
    this.#set({ ...this.#state, time: at, paused: false });
  }

  pause() {
    this.#comparison = undefined;

    if (this.#cueSrc !== undefined) this.#clearCue();
    else this.#playOnLoad = false;

    if (this.#composition) {
      this.#cancelFrame();
      this.#set({ ...this.#state, paused: true });
    } else if (this.#video === undefined) {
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
      const { duration } = this.#state;
      const at = duration > 0 ? clamp(time, duration) : Math.max(0, time);

      if (this.#state.paused && !this.#scrubbing && at !== this.#state.time) markCause("seek");
      this.#origin = originAt(performance.now(), at);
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

  #clearCue() {
    this.#cue = undefined;
    this.#cueSrc = undefined;
    this.#playOnLoad = false;
  }

  #takeCompositionCue() {
    if (this.#cueSrc !== undefined) return undefined;
    const cue = this.#cue;
    this.#cue = undefined;

    return cue;
  }

  /** Jump to `time` in the file about to load, rather than the one showing now, and maybe play it. */
  seekOnLoad(time: number, play = false, src?: string) {
    this.#cue = time;
    this.#cueSrc = src;
    this.#playOnLoad = play;
  }

  /** Play from `time` now if the requested source has loaded, or once it does. */
  playFrom(time: number, expectedSrc?: string) {
    const video = this.#video;

    const ready =
      expectedSrc === undefined
        ? this.#composition ||
          (video !== undefined && video.readyState >= HTMLMediaElement.HAVE_METADATA)
        : video !== undefined &&
          video.getAttribute("src") === expectedSrc &&
          (video.readyState >= HTMLMediaElement.HAVE_METADATA ||
            this.#state.settledSrc === expectedSrc);

    if (!ready) return this.seekOnLoad(time, true, expectedSrc);
    this.#clearCue();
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

  #tick = (now = performance.now()) => {
    const frame = this.#frame;

    if (frame) cancelAnimationFrame(frame);

    if (this.#composition) {
      const step = stepClock({
        now,
        origin: this.#origin,
        time: this.#state.time,
        period: this.#comparison ? 0 : this.#period,
        duration: this.#state.duration,
        loop: this.#loop,
        audio: this.#comparison ? undefined : this.#audioTime?.(),
      });

      if (step.kind === "loop") {
        if (this.#comparison) {
          this.#origin = originAt(now, step.loopStart);
          this.#set({ ...this.#state, time: step.loopStart });
        } else this.seek(step.loopStart);
      } else {
        this.#origin = step.origin;

        if (step.paused) this.#comparison = undefined;

        if (step.paused || !this.#holdPicture?.(this.#state.time, step.time) || this.#comparison)
          this.#set({ ...this.#state, time: step.time, paused: step.paused });
      }

      if (this.#composition && this.#frame === frame)
        this.#frame = this.#state.paused ? 0 : requestAnimationFrame(this.#tick);

      return;
    }

    this.#read();
    this.#frame = this.#video?.paused === false ? requestAnimationFrame(() => this.#tick()) : 0;
  };

  /** Copy the element's state, wrapping a playing loop that ran past its end. */
  #read(reset = false) {
    const video = this.#video;

    if (video === undefined) return;

    this.#set(
      readVideoState(video, this.#state, {
        preview: this.#preview,
        scrubbing: this.#scrubbing,
        reset,
        loop: this.#loop,
      }),
    );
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
