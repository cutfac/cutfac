import { ExactFrameRing, exactStreamAction, type ExactShot } from "./playback-frames.ts";
import type { OpenResult, PlaybackReply, PlaybackRequest } from "./playback-protocol.ts";

const OPEN_SERIAL = 0;

export interface StreamWorker {
  postMessage(message: PlaybackRequest, transfer: Transferable[]): void;
  onMessage(listener: (event: MessageEvent<PlaybackReply>) => void): void;
  onError(listener: () => void): void;
  terminate(): void;
}

function defaultWorker(): StreamWorker {
  const worker = new Worker(new URL("./playback-worker.ts", import.meta.url), {
    type: "module",
  });

  return {
    postMessage: (message, transfer) => worker.postMessage(message, transfer),
    onMessage: (listener) => worker.addEventListener("message", listener),
    onError: (listener) => worker.addEventListener("error", listener),
    terminate: () => worker.terminate(),
  };
}

export interface MutableWindow {
  url: string;
  key: string;
  last: number;
  newest: number | undefined;
}

export class Stream {
  url: string | undefined;
  readonly ring = new ExactFrameRing<VideoFrame>();
  readonly window: MutableWindow = { url: "", key: "", last: 0, newest: undefined };
  key: string | undefined;
  last: number | undefined;
  serial = 0;
  failed = false;
  suspended = false;
  released = false;
  eof = false;
  fps: number | null = null;
  onOpened: ((result: OpenResult) => void) | undefined;
  onRate: ((fps: number | null) => void) | undefined;
  onFailed: (() => void) | undefined;
  #disposed = false;
  readonly #worker: StreamWorker;

  constructor(worker?: StreamWorker) {
    this.#worker = worker ?? defaultWorker();
    this.#worker.onError(() => this.#fail());
    this.#worker.onMessage(({ data }) => this.#receive(data));
  }

  open(url: string, filmFps: number, probe: boolean, fps: number | null) {
    if (this.failed || this.#disposed) return;
    this.url = url;
    this.suspended = false;
    this.released = false;
    this.fps = probe ? null : fps;
    this.#post({ type: "open", serial: OPEN_SERIAL, url, filmFps, probe, fps });
  }

  pause() {
    if (this.failed || this.#disposed || this.suspended) return;
    this.suspended = true;
    this.#post({ type: "pause" });
  }

  release() {
    if (this.failed || this.#disposed || this.released) return;
    this.released = true;
    this.suspended = true;
    this.ring.clear();
    this.eof = false;
    this.#post({ type: "release" });
  }

  #post(message: PlaybackRequest) {
    this.#worker.postMessage(message, []);
  }

  #receive(data: PlaybackReply) {
    if (this.failed || this.#disposed) {
      if (data.type === "frame") data.frame.close();

      return;
    }

    switch (data.type) {
      case "opened":
        if (data.serial !== OPEN_SERIAL) return;
        this.onOpened?.(data.result);

        return;
      case "rate":
        if (data.serial !== OPEN_SERIAL) return;
        this.fps = data.fps;
        this.onRate?.(data.fps);

        return;
      case "frame":
        if (data.serial !== this.serial || this.released) {
          data.frame.close();

          return;
        }

        this.ring.add(data.frame);

        return;
      case "end":
        if (data.serial === this.serial && !this.released) this.eof = true;

        return;
      case "failed":
        if (data.serial === this.serial) this.#fail();
    }
  }

  #fail() {
    if (this.failed || this.#disposed) return;
    this.failed = true;
    this.onFailed?.();
  }

  seek(time: number) {
    if (this.failed || this.#disposed) return;
    this.serial += 1;
    this.suspended = false;
    this.released = false;
    this.eof = false;
    this.last = time;
    this.ring.clear();
    this.ring.trim(time);
    this.#post({ type: "seek", serial: this.serial, time });
  }

  action(request: ExactShot): "reuse" | "restart" {
    const newest = this.ring.newestMicros;

    this.window.url = this.url ?? request.url;
    this.window.key = this.key ?? request.key;
    this.window.last = this.last ?? request.target;
    this.window.newest = newest === undefined ? undefined : newest / 1_000_000;

    return exactStreamAction(this.window, request);
  }

  advance(time: number) {
    if (this.failed || this.#disposed || this.released) return;

    if (!this.suspended && this.last === time) return;
    this.last = time;
    this.suspended = false;
    this.#post({ type: "target", serial: this.serial, time });
  }

  recycle() {
    if (this.failed || this.#disposed) return false;
    this.ring.clear();
    this.url = undefined;
    this.key = undefined;
    this.last = undefined;
    this.serial = 0;
    this.suspended = false;
    this.released = false;
    this.eof = false;
    this.fps = null;
    this.#post({ type: "reset" });

    return true;
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.failed = true;
    this.ring.dispose();
    this.#worker.terminate();
  }
}
