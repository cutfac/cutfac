export const SEEK_FALLBACK_MS = 120;

export const PRIME_PLAYBACK_MS = 230;

export type SeekRequest =
  | { type: "open"; url: string }
  | { type: "seek"; serial: number; time: number }
  | { type: "cancel" };

export type SeekResult = { serial: number; frame: VideoFrame } | { failed: true };

interface Target {
  serial: number;
  time: number;
  frame?: VideoFrame;
  speculative: boolean;
}

export class FrameSeeker {
  #url = "";
  #worker: Worker | undefined;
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

    if (
      !("VideoDecoder" in globalThis) ||
      !("Worker" in globalThis) ||
      !/\.(mp4|m4v)(?:\?|$)/i.test(url)
    )
      return;
    this.#warmup = setTimeout(this.#open, 150);
  }

  #open = () => {
    clearTimeout(this.#warmup);
    this.#warmup = undefined;

    try {
      const worker = new Worker(new URL("./seek-worker.ts", import.meta.url), { type: "module" });
      this.#worker = worker;
      worker.addEventListener("error", () => {
        if (worker === this.#worker) this.#fallback();
      });

      worker.addEventListener("message", ({ data }: MessageEvent<SeekResult>) => {
        if ("failed" in data) {
          if (worker === this.#worker) this.#fallback();

          return;
        }

        if (worker !== this.#worker || data.serial !== this.#target?.serial)
          return data.frame.close();
        clearTimeout(this.#timer);
        this.#target.frame = data.frame;

        if (!this.#target.speculative) this.ready();
        else this.#timer = setTimeout(() => this.cancel(), 3000);
      });

      worker.postMessage(
        {
          type: "open",
          url: new URL(this.#url, location.href).href,
        } satisfies SeekRequest,
        [],
      );
    } catch {
      this.#fallback();
    }
  };

  get available() {
    return this.#worker !== undefined || this.#warmup !== undefined;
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
    if (this.#warmup !== undefined) this.#open();

    if (!this.#worker || time === this.#missed) return;
    this.#missed = undefined;

    if (this.#target?.time === time) {
      this.#target.speculative = false;

      if (this.#target.frame) clearTimeout(this.#timer);

      return this.#target.frame ?? "pending";
    }

    this.cancel();
    this.#target = { time, serial: ++this.#serial, speculative };
    this.#worker.postMessage(
      { type: "seek", time, serial: this.#serial } satisfies SeekRequest,
      [],
    );
    this.#timer = setTimeout(() => {
      const display = !this.#target?.speculative;
      this.#missed = time;
      this.cancel();

      if (display) this.ready();
    }, 400);

    return "pending";
  }

  #fallback() {
    const pending = this.#target !== undefined && !this.#target.speculative;
    const url = this.#url;
    this.dispose();
    this.#url = url;

    if (pending) this.ready();
  }

  cancel() {
    const target = this.#target;

    if (!target) return;
    clearTimeout(this.#timer);

    if (target.frame) target.frame.close();
    else this.#worker?.postMessage({ type: "cancel" } satisfies SeekRequest, []);
    this.#target = undefined;
  }

  dispose() {
    this.cancel();
    clearTimeout(this.#warmup);
    this.#warmup = undefined;
    this.#worker?.terminate();
    this.#worker = undefined;
    this.#url = "";
    this.#missed = undefined;
  }
}
