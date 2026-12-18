import { EncodedPacketSink, Input, MP4, UrlSource } from "mediabunny";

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

  async open() {
    const track = await this.#input.getPrimaryVideoTrack();

    if (!track || (await track.getRotation()) !== 0) return false;
    const config = await track.getDecoderConfig();

    if (
      !config?.codec.startsWith("avc1.") ||
      !config.description ||
      !config.codedWidth ||
      !config.codedHeight ||
      config.codedWidth * config.codedHeight > 1920 * 1088
    )
      return false;
    const aspect = await track.getPixelAspectRatio();
    const header = config.description;

    const avc = ArrayBuffer.isView(header)
      ? new Uint8Array(header.buffer, header.byteOffset, header.byteLength)
      : new Uint8Array(header);

    if (aspect.num !== aspect.den || avc[0] !== 1 || avc[4] !== 0xff) return false;

    this.#config = {
      ...config,
      hardwareAcceleration: "prefer-software",
      optimizeForLatency: false,
    };
    this.#sink = new EncodedPacketSink(track);

    return true;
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
