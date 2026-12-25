import type { EncodedPacket } from "mediabunny";

import {
  EXACT_BYTES_LIMIT,
  EXACT_DECODE_QUEUE,
  EXACT_FRAME_LIMIT,
  MAX_FRAME_BYTES,
} from "./playback-protocol.ts";
import { displayFrame, orientationSurface, type PacketFormat } from "./video-packet-format.ts";

export const MAX_PACKET_BYTES = 32 * 1024 * 1024;

const STALL_MS = 1500;

export interface FrameStreamControl {
  readonly signal: AbortSignal;
  readonly target: () => number;
  readonly lead: () => number;
  readonly wait: () => Promise<void>;
  readonly paused?: () => boolean;
  readonly capacity?: () => number;
}

// A dequeue means the codec accepted an input, not that its picture has left the codec.
export class PacketDecoder {
  readonly #decoder: VideoDecoder;
  readonly #surface: OffscreenCanvasRenderingContext2D | undefined;
  readonly #pending = new Map<number, number>();
  readonly #queueLimit: number;
  readonly #capacity: number;
  #pendingBytes = 0;
  #last = Number.NEGATIVE_INFINITY;
  #resume: (() => void) | undefined;
  #failure: Error | undefined;
  #closed = false;

  constructor(
    private readonly format: PacketFormat,
    private readonly signal: AbortSignal,
    private readonly output: (frame: VideoFrame) => void,
  ) {
    this.#surface = orientationSurface(format);
    this.#capacity = Math.min(
      2 * EXACT_FRAME_LIMIT,
      Math.floor((2 * EXACT_BYTES_LIMIT) / format.bytes),
    );
    this.#queueLimit = Math.min(EXACT_DECODE_QUEUE, Math.floor(MAX_FRAME_BYTES / format.bytes));
    this.#decoder = new VideoDecoder({
      output: (frame) => this.#receive(frame),
      error: (error) => this.#fail(error),
    });

    try {
      this.#decoder.configure(format.config);
      this.#decoder.addEventListener("dequeue", this.#wake);
      signal.addEventListener("abort", this.close);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  #receive(frame: VideoFrame) {
    if (this.#closed || this.#failure) {
      frame.close();

      return;
    }

    let picture = frame;

    try {
      const bytes = this.#pending.get(frame.timestamp);

      if (bytes === undefined || frame.timestamp <= this.#last)
        throw new Error(`Unexpected decoder PTS ${frame.timestamp} after ${this.#last}`);

      for (const pts of this.#pending.keys())
        if (pts < frame.timestamp)
          throw new Error(`Missing video PTS ${pts} before ${frame.timestamp}`);

      this.#pending.delete(frame.timestamp);
      this.#pendingBytes -= bytes;
      this.#last = frame.timestamp;
      picture = displayFrame(frame, this.format, this.#surface);
      this.output(picture);
      this.#wake();
    } catch (error) {
      picture.close();
      this.#fail(error instanceof Error ? error : new Error("Video output failed"));
    }
  }

  #fail(error: Error) {
    this.#failure ??= error;
    this.close();
  }

  #check() {
    if (this.#failure) throw this.#failure;
    this.signal.throwIfAborted();

    if (this.#closed) throw new Error("Video decoder closed");
  }

  #wake = () => this.#resume?.();

  #wait(trigger?: Promise<void>, timeout?: number) {
    return new Promise<void>((resolve) => {
      const timer =
        timeout === undefined
          ? undefined
          : setTimeout(() => this.#fail(new Error("Video decoder stalled")), timeout);

      const done = () => {
        clearTimeout(timer);

        if (this.#resume === done) this.#resume = undefined;
        resolve();
      };

      this.#resume = done;

      if (trigger) void trigger.then(done);
    });
  }

  async submit(packet: EncodedPacket, control?: FrameStreamControl) {
    if (packet.byteLength > MAX_PACKET_BYTES || packet.sideData.alpha)
      throw new Error("Unsupported video packet");
    let deadline: number | undefined;

    while (true) {
      this.#check();

      if (
        control &&
        (control.paused?.() || this.#last / 1_000_000 > control.target() + control.lead())
      ) {
        deadline = undefined;
        await this.#wait(control.wait());
        continue;
      }

      const available =
        Math.min(this.#capacity, control?.capacity?.() ?? this.#capacity) - (this.#surface ? 1 : 0);

      if (
        this.#pending.size < available &&
        this.#pendingBytes + packet.byteLength <= MAX_PACKET_BYTES &&
        this.#decoder.decodeQueueSize < this.#queueLimit
      )
        break;

      const now = performance.now();
      deadline ??= now + STALL_MS;

      if (now >= deadline) throw new Error("Video decoder stalled");
      await this.#wait(
        this.#pending.size >= available ? control?.wait() : undefined,
        deadline - now,
      );
    }

    const pts = packet.microsecondTimestamp;

    if (this.#pending.has(pts) || pts <= this.#last)
      throw new Error("Ambiguous video presentation timestamp");
    this.#pending.set(pts, packet.byteLength);
    this.#pendingBytes += packet.byteLength;
    this.#decoder.decode(packet.toEncodedVideoChunk());
  }

  async flush() {
    this.#check();
    const timer = setTimeout(() => this.#fail(new Error("Video drain stalled")), STALL_MS);

    try {
      await this.#decoder.flush();
      this.#check();

      if (this.#pending.size) throw new Error("Incomplete video decode");
    } catch (error) {
      throw this.#failure ?? error;
    } finally {
      clearTimeout(timer);
    }
  }

  close = () => {
    if (this.#closed) return;
    this.#closed = true;
    this.signal.removeEventListener("abort", this.close);
    this.#decoder.removeEventListener("dequeue", this.#wake);

    if (this.#decoder.state !== "closed") this.#decoder.close();

    if (this.#surface) this.#surface.canvas.width = 0;
    this.#wake();
  };
}
