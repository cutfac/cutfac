import { ExactFrameRing, exactStreamAction, type ExactShot } from "./playback-frames.ts";
import type { OpenResult, PlaybackReply, PlaybackRequest } from "./playback-protocol.ts";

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
  readonly #tickets = new WeakMap<VideoFrame, number>();
  readonly ring = new ExactFrameRing<VideoFrame>(undefined, undefined, (frame) =>
    this.#returnCredit(frame),
  );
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
  #openSerial: number | undefined;
  readonly #worker: StreamWorker;

  constructor(worker?: StreamWorker) {
    this.#worker = worker ?? defaultWorker();
    this.#worker.onError(() => this.#fail());
    this.#worker.onMessage(({ data }) => this.#receive(data));
  }

  open(url: string, filmFps: number, probe: boolean, fps: number | null) {
    if (this.failed || this.#disposed) return;

    if (this.url !== undefined) this.recycle();
    this.#openSerial = this.serial;
    this.url = url;
    this.suspended = false;
    this.released = false;
    this.fps = probe ? null : fps;
    this.#post({ type: "open", serial: this.#openSerial, url, filmFps, probe, fps });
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
    this.eof = false;
    this.#post({ type: "release" });
    this.ring.clear();
  }

  #post(message: PlaybackRequest) {
    this.#worker.postMessage(message, []);
  }

  #returnCredit(frame: VideoFrame) {
    const ticket = this.#tickets.get(frame);

    if (ticket === undefined || this.#disposed) return;
    this.#tickets.delete(frame);
    this.#post({ type: "credit", ticket });
  }

  #receive(data: PlaybackReply) {
    if (this.failed || this.#disposed) {
      if (data.type === "frame") data.frame.close();

      return;
    }

    switch (data.type) {
      case "opened":
        if (data.serial !== this.#openSerial) return;
        this.onOpened?.(data.result);

        return;
      case "rate":
        if (data.serial !== this.#openSerial) return;
        this.fps = data.fps;
        this.onRate?.(data.fps);

        return;
      case "frame":
        if (data.ticket !== undefined) this.#tickets.set(data.frame, data.ticket);

        if (data.serial !== this.serial || this.released) {
          this.#returnCredit(data.frame);
          data.frame.close();

          return;
        }

        this.ring.add(data.frame);

        return;
      case "end":
        if (data.serial === this.serial && !this.released) this.eof = true;

        return;
      case "failed":
        if (data.serial === this.serial && !this.released) this.#fail();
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
    this.#post({ type: "seek", serial: this.serial, time });
    this.ring.clear();
    this.ring.trim(time);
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
    this.#post({ type: "reset" });
    this.ring.clear();
    this.url = undefined;
    this.key = undefined;
    this.last = undefined;
    this.serial++;
    this.#openSerial = undefined;
    this.suspended = false;
    this.released = false;
    this.eof = false;
    this.fps = null;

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
