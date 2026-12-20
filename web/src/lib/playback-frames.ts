import { pictureAt, secondsAt, type FrameRate, type Track } from "../../../src/core/composition.ts";
import {
  EXACT_BACKWARD_SLACK,
  EXACT_BYTES_LIMIT,
  EXACT_FORWARD_JUMP,
  EXACT_FRAME_LIMIT,
  type RateStatus,
} from "./playback-protocol.ts";

export {
  EXACT_BACKWARD_SLACK,
  EXACT_BYTES_LIMIT,
  EXACT_DECODE_QUEUE,
  EXACT_FORWARD_JUMP,
  EXACT_FRAME_LIMIT,
  EXACT_LEAD_FILM_FRAMES,
  EXACT_LEAD_FRAMES,
  exactLeadSeconds,
  FramePrimer,
  type ExactResult,
  type ExactShot,
  type OpenResult,
  type PlaybackReply,
  type PlaybackRequest,
  type PrimeFrame,
  type RateStatus,
} from "./playback-protocol.ts";

export const EXACT_FPS_TOLERANCE = 0.001;

export const FRAME_TOLERANCE_SECONDS = 1e-6;

const FRAME_TOLERANCE_MICROS = 1;

export const frameMicros = (seconds: number) => Math.floor(seconds * 1_000_000);

export function sameFrameRate(source: number, film: FrameRate): boolean {
  return Math.abs(source - film.num / film.den) <= EXACT_FPS_TOLERANCE;
}

export function usesExactPlayback(
  speed: number | undefined,
  film: FrameRate,
  status: RateStatus,
  fps: number | null,
): boolean {
  if (status === "unsupported" || status === "failed") return false;

  if ((speed ?? 1) !== 1) return true;

  if (status !== "ok" || fps === null) return false;

  return !sameFrameRate(fps, film);
}

export function exactTarget(film: FrameRate, track: Track, frame: number): number {
  return secondsAt(film, pictureAt(track, frame));
}

export function exactShotKey(sceneId: string, shotFrom: number, video: Track): string {
  return `${sceneId}:${shotFrom}:${video.src}:${video.offset ?? 0}:${video.phase ?? 0}:${video.speed ?? 1}`;
}

export function exactFrameCurrent(
  timestampSeconds: number,
  targetSeconds: number,
  final: boolean,
  sourceFps: number | null,
): boolean {
  if (final) return true;

  if (sourceFps === null || sourceFps <= 0) return false;

  const age = targetSeconds - timestampSeconds;

  return age >= -FRAME_TOLERANCE_SECONDS && age < 1 / sourceFps - FRAME_TOLERANCE_SECONDS;
}

export interface RasterFrame {
  readonly timestamp: number;
  readonly codedWidth: number;
  readonly codedHeight: number;
  close(): void;
}

const frameBytes = (frame: Pick<RasterFrame, "codedWidth" | "codedHeight">) =>
  frame.codedWidth * frame.codedHeight * 4;

export class ExactFrameRing<T extends RasterFrame> {
  readonly #frames: T[] = [];
  #bytes = 0;
  #target = Number.NEGATIVE_INFINITY;
  #gap: number | undefined;

  constructor(
    private readonly count = EXACT_FRAME_LIMIT,
    private readonly maxBytes = EXACT_BYTES_LIMIT,
  ) {}

  get size() {
    return this.#frames.length;
  }

  get bytes() {
    return this.#bytes;
  }

  get gapMicros() {
    return this.#gap;
  }

  get oldestMicros(): number | undefined {
    return this.#frames[0]?.timestamp;
  }

  get newestMicros(): number | undefined {
    return this.#frames.at(-1)?.timestamp;
  }

  at(seconds: number): T | undefined {
    const limit = frameMicros(seconds) + FRAME_TOLERANCE_MICROS;
    let found: T | undefined;

    for (const frame of this.#frames) {
      if (frame.timestamp > limit) break;
      found = frame;
    }

    return found;
  }

  ahead(seconds: number): boolean {
    const newest = this.newestMicros;

    return newest !== undefined && newest > frameMicros(seconds) + FRAME_TOLERANCE_MICROS;
  }

  trim(seconds: number) {
    this.#target = frameMicros(seconds);
    this.#trim();
  }

  add(frame: T): boolean {
    let index = this.#frames.length;

    while (index > 0 && (this.#frames[index - 1]?.timestamp ?? 0) > frame.timestamp) index--;

    const previous = this.#frames[index - 1];

    if (previous !== undefined && previous.timestamp === frame.timestamp) {
      frame.close();

      return false;
    }

    this.#frames.splice(index, 0, frame);
    this.#bytes += frameBytes(frame);
    this.#trim();
    this.#shrink();

    return this.#frames.includes(frame);
  }

  clear() {
    for (const frame of this.#frames) frame.close();

    this.#frames.length = 0;
    this.#bytes = 0;
    this.#target = Number.NEGATIVE_INFINITY;
    this.#gap = undefined;
  }

  dispose() {
    this.clear();
  }

  #trim() {
    const limit = this.#target + FRAME_TOLERANCE_MICROS;
    let best = -1;

    for (let index = 0; index < this.#frames.length; index++) {
      const frame = this.#frames[index];

      if (frame === undefined || frame.timestamp > limit) break;
      best = index;
    }

    if (best <= 0) return;

    for (let index = 0; index < best; index++) {
      const frame = this.#frames[index];

      if (frame === undefined) continue;
      this.#bytes -= frameBytes(frame);
      frame.close();
    }

    this.#frames.splice(0, best);
  }

  #shrink() {
    while (
      this.#frames.length > 0 &&
      (this.#frames.length > this.count || this.#bytes > this.maxBytes)
    ) {
      const dropped = this.#frames.pop();

      if (dropped === undefined) break;

      this.#bytes -= frameBytes(dropped);
      dropped.close();

      if (dropped.timestamp > this.#target + FRAME_TOLERANCE_MICROS)
        this.#gap =
          this.#gap === undefined ? dropped.timestamp : Math.min(this.#gap, dropped.timestamp);
    }
  }
}

export interface ExactWindow {
  readonly url: string;
  readonly key: string;
  readonly last: number;
  readonly newest: number | undefined;
}

export function exactStreamAction(
  window: ExactWindow,
  request: { readonly url: string; readonly key: string; readonly target: number },
): "reuse" | "restart" {
  if (window.url !== request.url || window.key !== request.key) return "restart";

  if (request.target < window.last - EXACT_BACKWARD_SLACK) return "restart";

  const frontier = window.newest ?? window.last;

  if (request.target > frontier + EXACT_FORWARD_JUMP) return "restart";

  return "reuse";
}
