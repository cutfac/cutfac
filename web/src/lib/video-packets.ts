import {
  EncodedPacketSink,
  Input,
  MP4,
  QTFF,
  UrlSource,
  WEBM,
  type EncodedPacket,
  type InputVideoTrack,
} from "mediabunny";

import {
  MAX_PACKET_BYTES,
  PacketDecoder,
  type FrameStreamControl,
} from "./video-packet-decoder.ts";
import { packetFormat, type PacketFormat } from "./video-packet-format.ts";

export type { FrameStreamControl } from "./video-packet-decoder.ts";

const MAX_PREROLL_PACKETS = 512;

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

export class VideoPackets {
  readonly #input: Input;
  #track: InputVideoTrack | undefined;
  #rejection: "unsupported" | undefined;
  #sink: EncodedPacketSink | undefined;
  #format: PacketFormat | undefined;
  #decoder: PacketDecoder | undefined;

  constructor(url: string) {
    this.#input = new Input({
      formats: [MP4, QTFF, WEBM],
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

  get frameBytes() {
    if (!this.#format) throw new Error("Video not open");

    return this.#format.bytes;
  }

  async open() {
    const reject = () => {
      this.#rejection = "unsupported";

      return false;
    };

    this.#rejection = undefined;

    if (!(await this.#input.canRead())) return reject();
    const container = await this.#input.getFormat();
    const track = await this.#input.getPrimaryVideoTrack();

    if (!track) return reject();
    const format = await packetFormat(container, track);

    if (!format) return reject();
    this.#format = format;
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

  #start(signal: AbortSignal, output: (frame: VideoFrame) => void) {
    signal.throwIfAborted();

    if (this.#decoder || !this.#format) throw new Error("Video decoder unavailable");
    this.#decoder = new PacketDecoder(this.#format, signal, output);

    return this.#decoder;
  }

  async read(at: number, signal: AbortSignal) {
    const sink = this.#sink;

    if (!sink || !this.#format || signal.aborted) return;
    const target = await sink.getPacket(at + 0.000001, { metadataOnly: true });

    if (!target || signal.aborted) return;
    let packet = await sink.getKeyPacket(target.timestamp, { verifyKeyPackets: true });

    if (!packet || signal.aborted || packet.sequenceNumber > target.sequenceNumber) return;
    let match: VideoFrame | undefined;

    const decoder = this.#start(signal, (frame) => {
      if (frame.timestamp === target.microsecondTimestamp && !match) match = frame;
      else frame.close();
    });

    let total = 0;
    let count = 0;

    try {
      // Sequence numbers order packets, but WebM uses byte positions, not frame ordinals.
      while (packet && !signal.aborted && packet.sequenceNumber <= target.sequenceNumber) {
        total += packet.byteLength;

        if (count++ > MAX_PREROLL_PACKETS || total > MAX_PACKET_BYTES) return;
        const last = packet.sequenceNumber === target.sequenceNumber;

        if (last || !this.#format.skipDisposable || !disposable(packet.data))
          await decoder.submit(packet);

        if (last) {
          await decoder.flush();

          if (signal.aborted) return;
          const frame = match;
          match = undefined;

          return frame;
        }

        if (signal.aborted) return;
        packet = await sink.getNextPacket(packet);
      }
    } finally {
      match?.close();
      decoder.close();

      if (this.#decoder === decoder) this.#decoder = undefined;
    }
  }

  async stream(
    from: number,
    control: FrameStreamControl,
    output: (frame: VideoFrame) => void,
  ): Promise<void> {
    const sink = this.#sink;

    if (!sink || !this.#format || control.signal.aborted) return;

    const time = Math.max(0, from) + 0.000001;

    let packet: EncodedPacket | null = await sink.getKeyPacket(time, { verifyKeyPackets: true });

    if (!packet && !control.signal.aborted)
      packet = await sink.getFirstKeyPacket({ verifyKeyPackets: true });

    if (control.signal.aborted) return;

    if (!packet) throw new Error("No video key packet");
    const decoder = this.#start(control.signal, output);

    try {
      while (packet && !control.signal.aborted) {
        await decoder.submit(packet, control);

        if (control.signal.aborted) return;
        packet = await sink.getNextPacket(packet);
      }

      if (!control.signal.aborted) await decoder.flush();
    } finally {
      decoder.close();

      if (this.#decoder === decoder) this.#decoder = undefined;
    }
  }

  reset() {
    this.#decoder?.close();
    this.#decoder = undefined;
  }

  dispose() {
    this.reset();
    this.#sink = undefined;
    this.#track = undefined;
    this.#format = undefined;
    this.#input.dispose();
  }
}
