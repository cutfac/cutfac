import { scrubBudget, type Lease, type ScrubRole } from "./playback-budget.ts";
import { isPacketSource } from "./video-admission.ts";

export const SEEK_FALLBACK_MS = 120;

export const PRIME_PLAYBACK_MS = 230;

export type SeekRequest =
  | { type: "open"; url: string }
  | { type: "seek"; serial: number; time: number }
  | { type: "cancel" };

export type SeekResult = { serial: number; frame: VideoFrame } | { failed: true; serial?: number };

interface Target {
  serial: number;
  time: number;
  frame?: VideoFrame;
  speculative: boolean;
}

export class FrameSeeker {
  #url = "";
  #eligible = false;
  #worker: Worker | undefined;
  #lease: Lease<ScrubRole> | undefined;
  #serial = 0;
  #missed: number | undefined;
  #target: Target | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #warmup: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly ready: () => void) {}

  warm(url: string) {
    if (this.#url === url) return;
    this.dispose();
    this.#url = url;

    this.#eligible = "VideoDecoder" in globalThis && "Worker" in globalThis && isPacketSource(url);

    if (this.#eligible)
      this.#warmup = setTimeout(() => {
        if (this.#open("warm")) this.#expire();
      }, 150);
  }

  #open(role: ScrubRole): Worker | undefined {
    clearTimeout(this.#warmup);
    this.#warmup = undefined;

    if (this.#worker && this.#lease) {
      this.#lease.role = role;

      return this.#worker;
    }

    this.#lease = scrubBudget.reserve(role, () => this.#evicted());

    if (!this.#lease) return undefined;

    try {
      const worker = new Worker(new URL("./seek-worker.ts", import.meta.url), { type: "module" });
      this.#worker = worker;
      worker.addEventListener("error", () => {
        if (worker === this.#worker) this.#fallback(true);
      });

      worker.addEventListener("message", ({ data }: MessageEvent<SeekResult>) => {
        if ("failed" in data) {
          if (worker !== this.#worker) return;

          if (data.serial === undefined) this.#fallback(true);
          else if (data.serial === this.#target?.serial) this.#fallback(false);

          return;
        }

        if (worker !== this.#worker || data.serial !== this.#target?.serial || this.#target.frame)
          return data.frame.close();
        this.#target.frame = data.frame;
        this.#expire();

        if (!this.#target.speculative) this.ready();
      });

      worker.postMessage(
        {
          type: "open",
          url: new URL(this.#url, location.href).href,
        } satisfies SeekRequest,
        [],
      );

      return this.#worker;
    } catch {
      this.#fallback(true);

      return undefined;
    }
  }

  get available() {
    return this.#eligible;
  }

  matches(time: number) {
    return this.#target?.time === time;
  }

  prefetch(time: number) {
    if (this.#target && ((!this.#target.speculative && !this.#target.frame) || this.matches(time)))
      return;
    this.#read(time, true);
  }

  seek(time: number) {
    return this.#read(time, false);
  }

  #read(time: number, speculative: boolean): VideoFrame | "pending" | undefined {
    if (!this.#eligible || time === this.#missed) return undefined;
    this.#missed = undefined;

    if (this.#target?.time === time) {
      this.#target.speculative = false;

      if (this.#lease) this.#lease.role = "scrub";

      return this.#target.frame ?? "pending";
    }

    this.cancel();
    const worker = this.#open(speculative ? "prefetch" : "scrub");

    if (!worker) return undefined;
    clearTimeout(this.#timer);
    this.#target = { time, serial: ++this.#serial, speculative };
    this.#timer = setTimeout(() => this.#fallback(false), 400);
    worker.postMessage({ type: "seek", time, serial: this.#serial } satisfies SeekRequest, []);

    return "pending";
  }

  #expire() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#close(), 3000);
  }

  #evicted() {
    const target = this.#target;
    this.#close();

    if (!target || target.speculative || target.frame) return;

    // Redrawing the displaced preview must not steal the worker back from the newer seek.
    queueMicrotask(() => {
      if (target.serial !== this.#serial) return;
      this.#missed = target.time;

      try {
        this.ready();
      } finally {
        this.#missed = undefined;
      }
    });
  }

  #fallback(openFailed: boolean) {
    const target = this.#target;
    this.#close();

    if (openFailed) this.#eligible = false;
    else this.#missed = target?.time;

    if (target && !target.speculative && !target.frame) this.ready();
  }

  cancel() {
    const target = this.#target;

    if (!target) return;
    this.#target = undefined;

    if (target.frame) target.frame.close();
    else this.#worker?.postMessage({ type: "cancel" } satisfies SeekRequest, []);

    if (this.#lease) this.#lease.role = "warm";
    this.#expire();
  }

  #close() {
    clearTimeout(this.#timer);
    clearTimeout(this.#warmup);
    this.#warmup = undefined;
    this.#target?.frame?.close();
    this.#target = undefined;
    this.#worker?.terminate();
    this.#worker = undefined;
    this.#lease?.release();
    this.#lease = undefined;
  }

  dispose() {
    this.#serial++;
    this.#close();
    this.#url = "";
    this.#eligible = false;
    this.#missed = undefined;
  }
}
