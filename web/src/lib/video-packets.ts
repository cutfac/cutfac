import {
  EncodedPacketSink,
  Input,
  MP4,
  UrlSource,
  type EncodedPacket,
  type InputVideoTrack,
} from "mediabunny";

import { EXACT_DECODE_QUEUE } from "./playback-protocol.ts";

// Only non-reference AVC slices may be discarded. Keep parameter changes and unfamiliar NAL units.
function disposable(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  while (offset + 4 < bytes.length) {
    const size = view.getUint32(offset);

    if (size === 0 || bytes[offset + 4] !== 1) return false;
    offset += 4 + size;
  }

  return offset > 0 && offset === bytes.length;
}

export interface FrameStreamControl {
  readonly signal: AbortSignal;
  readonly target: () => number;
  readonly lead: () => number;
  readonly wait: () => Promise<void>;
  readonly paused?: () => boolean;
}

export class VideoPackets {
  readonly #input: Input;
  #track: InputVideoTrack | undefined;
  #rejection: "unsupported" | undefined;
  #sink: EncodedPacketSink | undefined;
  #config: VideoDecoderConfig | undefined;
  #decoder: VideoDecoder | undefined;
  #timestamp = -1;
  #frame: VideoFrame | undefined;

  constructor(url: string) {
    this.#input = new Input({
      formats: [MP4],
      source: new UrlSource(new URL(url, location.href), {
        maxCacheSize: 8 * 1024 * 1024,
        parallelism: 1,
        getRetryDelay: () => null,
        handleUnhandledError: () => this.dispose(),
      }),
    });
  }

  get rejection() {
    return this.#rejection;
  }

  async open() {
    const reject = () => {
      this.#rejection = "unsupported";

      return false;
    };

    this.#rejection = undefined;

    const track = await this.#input.getPrimaryVideoTrack();

    if (!track || (await track.getRotation()) !== 0) return reject();
    const config = await track.getDecoderConfig();

    if (
      !config?.codec.startsWith("avc1.") ||
      !config.description ||
      !config.codedWidth ||
      !config.codedHeight ||
      config.codedWidth * config.codedHeight > 1920 * 1088
    )
      return reject();
    const aspect = await track.getPixelAspectRatio();
    const header = config.description;

    const avc = ArrayBuffer.isView(header)
      ? new Uint8Array(header.buffer, header.byteOffset, header.byteLength)
      : new Uint8Array(header);

    if (aspect.num !== aspect.den || avc[0] !== 1 || avc[4] !== 0xff) return reject();

    const candidate: VideoDecoderConfig = {
      ...config,
      hardwareAcceleration: "prefer-software",
      optimizeForLatency: false,
    };

    try {
      const support = await VideoDecoder.isConfigSupported(candidate);

      if (!support.supported) return reject();
    } catch {
      return reject();
    }

    this.#config = candidate;
    this.#sink = new EncodedPacketSink(track);
    this.#track = track;

    return true;
  }

  async frameRate() {
    const track = this.#track;

    if (!track) return null;

    try {
      const metrics = await track.computeFrameRateMetrics();
      const rate = metrics.underlyingFrameRate ?? metrics.bestGuessFrameRate;

      return Number.isFinite(rate) && rate > 0 ? rate : null;
    } catch {
      return null;
    }
  }

  async read(at: number, signal: AbortSignal) {
    const sink = this.#sink;

    if (!sink || !this.#config) return;
    const time = at + 0.000001;
    const target = await sink.getPacket(time, { metadataOnly: true });

    if (!target || signal.aborted) return;
    let packet = await sink.getKeyPacket(time, { verifyKeyPackets: true });

    if (
      !packet ||
      signal.aborted ||
      packet.sequenceNumber > target.sequenceNumber ||
      target.sequenceNumber - packet.sequenceNumber > 512
    )
      return;
    this.#timestamp = target.microsecondTimestamp;

    if (!this.#decoder || this.#decoder.state === "closed") {
      this.#decoder = new VideoDecoder({
        error: () => this.reset(),
        output: (frame) => {
          if (frame.timestamp !== this.#timestamp || this.#frame) frame.close();
          else this.#frame = frame;
        },
      });
      this.#decoder.configure(this.#config);
    }

    const decoder = this.#decoder;
    let total = 0;

    while (packet && !signal.aborted) {
      total += packet.byteLength;

      if (total > 32 * 1024 * 1024) return;
      const last = packet.sequenceNumber === target.sequenceNumber;

      if (last || !disposable(packet.data)) decoder.decode(packet.toEncodedVideoChunk());

      if (last) {
        await decoder.flush();

        if (signal.aborted) return;
        const frame = this.#frame;
        this.#frame = undefined;

        return frame;
      }

      packet = await sink.getNextPacket(packet);
    }
  }

  /**
   * Decodes sequentially from the key packet at or before `from`, passing each presentation-order
   * frame to `output`. Keeps at most `lead` seconds of frames decoded past `target()`, then waits
   * for `wait()` to resolve before decoding more.
   */
  async stream(
    from: number,
    control: FrameStreamControl,
    output: (frame: VideoFrame) => void,
  ): Promise<void> {
    const sink = this.#sink;
    const config = this.#config;

    if (!sink || !config || control.signal.aborted) return;

    const time = Math.max(0, from) + 0.000001;

    const key =
      (await sink.getKeyPacket(time, { verifyKeyPackets: true })) ??
      (await sink.getFirstKeyPacket({ verifyKeyPackets: true }));

    if (!key || control.signal.aborted) return;

    let packet: EncodedPacket | null = key;
    let failure: unknown;
    let lastTimestamp = Number.NEGATIVE_INFINITY;
    let slot: (() => void) | undefined;

    const wake = () => {
      const done = slot;
      slot = undefined;
      done?.();
    };

    const pause = (trigger?: Promise<void>) =>
      new Promise<void>((resolve) => {
        const done = () => {
          if (slot === done) slot = undefined;
          resolve();
        };

        slot = done;

        if (trigger !== undefined) void trigger.then(done);
      });

    const decoder = new VideoDecoder({
      error: (error) => {
        failure = error;
        wake();
      },
      output: (frame) => {
        if (failure !== undefined || control.signal.aborted) {
          frame.close();

          return;
        }

        lastTimestamp = frame.timestamp / 1_000_000;
        output(frame);
      },
    });

    const abort = () => wake();
    const dequeue = () => wake();

    try {
      control.signal.addEventListener("abort", abort);
      decoder.addEventListener("dequeue", dequeue);
      decoder.configure(config);

      while (!control.signal.aborted && failure === undefined) {
        if (control.paused?.()) {
          await pause(control.wait());
          continue;
        }

        if (packet !== null && lastTimestamp > control.target() + control.lead()) {
          await pause(control.wait());
          continue;
        }

        if (packet === null) break;

        if (decoder.decodeQueueSize >= EXACT_DECODE_QUEUE) {
          await pause();
          continue;
        }

        decoder.decode(packet.toEncodedVideoChunk());
        packet = await sink.getNextPacket(packet);
      }

      if (!control.signal.aborted && failure === undefined && packet === null)
        await decoder.flush();

      if (failure !== undefined && !control.signal.aborted) throw failure;
    } finally {
      control.signal.removeEventListener("abort", abort);
      decoder.removeEventListener("dequeue", dequeue);
      wake();

      if (decoder.state !== "closed") decoder.close();
    }
  }

  reset() {
    if (this.#decoder && this.#decoder.state !== "closed") this.#decoder.close();
    this.#decoder = undefined;
    this.#frame?.close();
    this.#frame = undefined;
  }

  dispose() {
    this.reset();
    this.#input.dispose();
  }
}
