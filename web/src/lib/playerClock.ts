import type { Loop } from "./playerState.ts";

export const originAt = (now: number, time: number) => now - time * 1000;

/** Where playback starts from `time`: inside a loop it wraps into the loop, and past the end it restarts. */
export const playbackStart = (time: number, duration: number, loop: Loop | undefined) =>
  loop && (time < loop.start || time >= loop.end) ? loop.start : time >= duration ? 0 : time;

export type ClockStep =
  | {
      readonly kind: "running";
      readonly origin: number;
      readonly time: number;
      readonly paused: boolean;
    }
  | { readonly kind: "loop"; readonly loopStart: number };

/** Advance the composition clock a frame, correcting drift and absorbing display jitter. */
export const stepClock = (clock: {
  readonly now: number;
  readonly origin: number;
  readonly time: number;
  readonly period: number;
  readonly duration: number;
  readonly loop: Loop | undefined;
  readonly audio: number | undefined;
}): ClockStep => {
  const elapsed = (clock.now - clock.origin) / 1000;
  const drift = clock.audio === undefined ? 0 : clock.audio - elapsed;

  let origin = clock.origin;

  // Media clocks advance in blocks. Keep the display cadence while correcting drift.
  if (Math.abs(drift) > 0.008 && Math.abs(drift) < 0.2) {
    origin -= Math.max(-2, Math.min(2, drift * 140));
  }

  const measured = Math.max(clock.time, (clock.now - origin) / 1000);
  const expected = clock.time + clock.period;
  // Near one refresh per frame, absorb fractional display jitter without accumulating drift.
  const time = Math.abs(expected - measured) < clock.period / 3 ? expected : measured;
  const loop = clock.loop;

  if (loop && loop.start < clock.duration && time >= Math.min(clock.duration, loop.end)) {
    return { kind: "loop", loopStart: loop.start };
  }

  return {
    kind: "running",
    origin,
    time: Math.min(time, clock.duration),
    paused: time >= clock.duration,
  };
};
