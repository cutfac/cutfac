export type RateStatus = "pending" | "ok" | "unsupported" | "failed";

export type OpenResult = "ok" | "unsupported" | "failed";

export interface ExactShot {
  readonly url: string;
  readonly key: string;
  readonly target: number;
}

export interface ExactResult {
  readonly frame: VideoFrame | undefined;
  readonly final: boolean;
}

export type PlaybackRequest =
  | {
      readonly type: "open";
      readonly serial: number;
      readonly url: string;
      readonly filmFps: number;
      readonly probe: boolean;
      readonly fps: number | null;
    }
  | { readonly type: "seek"; readonly serial: number; readonly time: number }
  | { readonly type: "target"; readonly serial: number; readonly time: number }
  | { readonly type: "credit"; readonly ticket: number }
  | { readonly type: "pause" }
  | { readonly type: "release" }
  | { readonly type: "reset" };

export type PlaybackReply =
  | { readonly type: "opened"; readonly serial: number; readonly result: OpenResult }
  | { readonly type: "rate"; readonly serial: number; readonly fps: number | null }
  | {
      readonly type: "frame";
      readonly serial: number;
      readonly frame: VideoFrame;
      readonly ticket?: number;
    }
  | { readonly type: "end"; readonly serial: number }
  | { readonly type: "failed"; readonly serial: number };

export const EXACT_LEAD_FRAMES = 3;

export const EXACT_LEAD_FILM_FRAMES = 2;

export const EXACT_DECODE_QUEUE = 3;

export const exactLeadSeconds = (sourceFps: number | null, filmFps: number | null): number => {
  const source = sourceFps !== null && sourceFps > 0 ? sourceFps : 30;
  const film = filmFps !== null && filmFps > 0 ? filmFps : 30;

  return Math.max(EXACT_LEAD_FRAMES / source, EXACT_LEAD_FILM_FRAMES / film);
};

export const EXACT_FRAME_LIMIT = 12;

export const EXACT_BYTES_LIMIT = 12 * 1920 * 1088 * 4;

export const MAX_FRAME_BYTES = EXACT_BYTES_LIMIT / 3;

export const EXACT_FORWARD_JUMP = 0.5;

export const EXACT_BACKWARD_SLACK = 0.0001;

export const EXACT_PAUSE_RELEASE_MS = 10_000;

export interface PrimeFrame {
  readonly timestamp: number;
  close(): void;
}

export class FramePrimer<T extends PrimeFrame> {
  #held: T | undefined;
  #primed = false;

  constructor(private readonly fromMicros: number) {}

  get size() {
    return this.#held === undefined ? 0 : 1;
  }

  push(frame: T, post: (frame: T) => void) {
    if (!this.#primed && frame.timestamp <= this.fromMicros) {
      if (this.#held === undefined || this.#held.timestamp <= frame.timestamp) {
        this.#held?.close();
        this.#held = frame;
      } else frame.close();

      return;
    }

    if (!this.#primed) {
      this.#primed = true;
      this.#release(post);
    }

    post(frame);
  }

  finish(post: (frame: T) => void) {
    this.#release(post);
  }

  close() {
    this.#held?.close();
    this.#held = undefined;
  }

  #release(post: (frame: T) => void) {
    const held = this.#held;

    if (held === undefined) return;
    this.#held = undefined;
    post(held);
  }
}
