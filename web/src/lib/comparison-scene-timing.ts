import { frameAt, frameUntil, type FrameRate } from "../../../src/core/composition.ts";
import type { Loop } from "./playerState.ts";

/** A playing selection loop in absolute frames. */
interface Cycle {
  readonly start: number;
  readonly length: number;
}

const inside = (cycle: Cycle | undefined, at: number): cycle is Cycle =>
  cycle !== undefined && at >= cycle.start && at < cycle.start + cycle.length;

const modulo = (value: number, length: number) => ((value % length) + length) % length;

/**
 * Paces a comparison pane's 3D scenes while playback runs: each render aims at the frame playback
 * will show when it finishes, counted round the selection loop, and a finished picture waits for
 * that frame. Only the player's own clock continues that work; a seek, a cut or a pause starts over.
 */
export class ScenePacing {
  #cycle: Cycle | undefined;
  #period = 1000 / 30;
  #at = -1;
  #movedAt = 0;
  #ticks = 0;
  #late = 0;
  #cost = 0;

  get ticks() {
    return this.#ticks;
  }

  watch(loop: Loop | undefined, fps: FrameRate) {
    this.#period = (fps.den * 1000) / fps.num;
    const start = loop && frameAt(fps, loop.start);
    const length = loop && start !== undefined ? frameUntil(fps, loop.end) - start : 0;
    this.#cycle = start !== undefined && length > 0 ? { start, length } : undefined;
  }

  /**
   * Playback moved to `at` within the same paint window. A clock tick or a wrap onto the loop start
   * that the wall clock allows returns the frames played, and whether a picture held for `held`
   * still lies ahead; anything else is a jump.
   */
  move(at: number, playing: boolean, advancing: boolean, held: number) {
    const from = this.#at;
    const now = performance.now();
    const elapsed = (now - this.#movedAt) / this.#period;
    this.#at = at;
    this.#movedAt = now;
    const cycle = this.#cycle;

    if (!playing || !inside(cycle, from) || !inside(cycle, at)) return undefined;

    const advance =
      at > from
        ? advancing
          ? at - from
          : undefined
        : at === cycle.start && cycle.start + cycle.length - from <= elapsed + 1
          ? cycle.start + cycle.length - from
          : undefined;

    if (advance === undefined) return undefined;
    this.#ticks += advance;

    // Playback can skip a refresh, and with it the frame a picture was held for.
    return { advance, keep: inside(cycle, held) && modulo(held - from, cycle.length) >= advance };
  }

  reset() {
    this.#late = 0;
  }

  /** The frame to render `at` within the paint window [first, last], and how far ahead it is. */
  target(at: number, first: number, last: number) {
    const elapsed = performance.now() - this.#movedAt + this.#cost;
    const lead = Math.floor(elapsed / this.#period) + this.#late;
    const cycle = this.#cycle;

    if (!inside(cycle, at)) {
      const target = Math.max(at, Math.min(at + lead, last));

      return { target, ahead: target - at };
    }

    const { start, length } = cycle;
    const low = Math.max(first, start);
    const high = Math.min(last, start + length - 1);
    const wrapped = start + modulo(at - start + lead, length);
    const target = wrapped >= low && wrapped <= high ? wrapped : low;

    return { target, ahead: modulo(target - at, length) };
  }

  /**
   * A render for `target`, `ahead` frames away at tick `ticks`, finished in `costMs`: whether its
   * picture waits for that frame. One playback passed waits for its next pass only when that is
   * no slower than drawing anew, so a long loop never locks on a stale picture.
   */
  finished(target: number, ahead: number, ticks: number, costMs: number, preparing: boolean) {
    this.#cost = costMs;
    const at = this.#at;

    if (target === at) return true;
    const cycle = this.#cycle;

    if (!inside(cycle, target) || !inside(cycle, at)) {
      if (target > at) return true;

      if (!preparing) this.#miss();

      return false;
    }

    const remaining = ahead - (this.#ticks - ticks);

    if (remaining > 0) return true;

    if (!preparing) this.#miss();
    const wait = modulo(remaining, cycle.length);

    return wait === 0 || wait * this.#period <= costMs + this.#period;
  }

  presented() {
    this.#late = Math.max(0, this.#late - 1);
  }

  // A late render adds a frame of lead; the draw cost carries the rest, so waits stay one draw long.
  #miss() {
    this.#late = Math.min(this.#late + 1, 2);
  }
}
