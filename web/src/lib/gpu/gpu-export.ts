import {
  BufferTarget,
  EncodedPacket,
  EncodedVideoPacketSource,
  Mp4OutputFormat,
  Output,
} from "mediabunny";

import { GpuCompositor } from "./gpu-compositor";
import type { GpuAdapterSummary, GpuFrameSpec } from "./gpu-types";

export interface GpuExportConfig {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly bitrate?: number;
  readonly codec?: string;
  readonly keyFrameInterval?: number;
  readonly hardwareAcceleration?: HardwareAcceleration;
}

export interface GpuExportStats {
  readonly framesEncoded: number;
  readonly totalRenderMs: number;
  readonly totalEncodeMs: number;
  readonly avgRenderMs: number;
  readonly exportFps: number;
  readonly byteLength: number;
  readonly codec: string;
  readonly adapter: GpuAdapterSummary;
}

export interface GpuExportResult {
  readonly bytes: Uint8Array;
  readonly stats: GpuExportStats;
}

function preferredAvcLevel(width: number, height: number, fps: number) {
  const pixels = width * height;
  const rate = pixels * fps;
  const hd = 1920 * 1080;
  const uhd = 3840 * 2160;

  if (pixels <= hd && rate <= hd * 30) return "avc1.640028";

  if (pixels <= hd && rate <= hd * 60) return "avc1.64002a";

  if (pixels <= uhd && rate <= uhd * 30) return "avc1.640033";

  return "avc1.640034";
}

async function probe(config: GpuExportConfig): Promise<VideoEncoderConfig> {
  if (!globalThis.VideoEncoder) throw new Error("WebCodecs video encoding unavailable");
  const { width, height, fps } = config;

  const codecs = new Set([
    config.codec ?? preferredAvcLevel(width, height, fps),
    "avc1.640034",
    "avc1.640033",
    "avc1.64002a",
    "avc1.640028",
    "avc1.4d002a",
    "avc1.42001f",
  ]);

  const preferences = new Set<HardwareAcceleration>([
    config.hardwareAcceleration ?? "prefer-hardware",
    "no-preference",
    "prefer-software",
  ]);

  for (const hardwareAcceleration of preferences) {
    for (const codec of codecs) {
      const candidate: VideoEncoderConfig = {
        width,
        height,
        codec,
        hardwareAcceleration,
        framerate: fps,
        avc: { format: "avc" },
        bitrate: config.bitrate ?? Math.max(1_000_000, Math.round(width * height * fps * 0.16)),
      };

      try {
        if ((await VideoEncoder.isConfigSupported(candidate)).supported) return candidate;
      } catch {
        continue;
      }
    }
  }

  throw new Error(`No supported AVC encoder for ${width}×${height} at ${fps} fps`);
}

export class GpuVideoExporter {
  private readonly target = new BufferTarget();
  private readonly output = new Output({ format: new Mp4OutputFormat(), target: this.target });
  private readonly videoSource = new EncodedVideoPacketSource("avc");
  private readonly encoder: VideoEncoder;
  private pendingMux = Promise.resolve();
  private failure: Error | undefined;
  private wake: (() => void) | undefined;
  private disposed = false;
  private finishing = false;
  private frames = 0;
  private renderMs = 0;
  private encodeMs = 0;
  private readonly started = performance.now();

  private constructor(
    private readonly config: GpuExportConfig,
    private readonly canvas: OffscreenCanvas,
    private readonly compositor: GpuCompositor,
    private readonly codec: string,
  ) {
    this.output.addVideoTrack(this.videoSource, { frameRate: config.fps });
    this.encoder = new VideoEncoder({
      error: (error) => this.fail(error),
      output: (chunk, meta) => {
        this.pendingMux = this.pendingMux
          .then(async () => {
            if (this.failure || this.disposed) return;
            await this.videoSource.add(EncodedPacket.fromEncodedChunk(chunk), meta);
          })
          .catch((error) => this.fail(error instanceof Error ? error : new Error(String(error))));
      },
    });
    this.encoder.ondequeue = () => this.wake?.();
  }

  get device(): GPUDevice {
    this.check();

    return this.compositor.device;
  }

  static async create(config: GpuExportConfig): Promise<GpuVideoExporter> {
    const { width, height, fps } = config;

    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      !Number.isFinite(fps) ||
      fps <= 0
    ) {
      throw new RangeError("Expected positive frame dimensions and frame rate");
    }

    const { codec, bitrate, keyFrameInterval } = config;

    if (codec !== undefined && !/^avc[13]\./i.test(codec)) {
      throw new RangeError("Expected an AVC codec");
    }

    if (bitrate !== undefined && (!Number.isFinite(bitrate) || bitrate <= 0)) {
      throw new RangeError("Expected a positive finite bitrate");
    }

    if (
      keyFrameInterval !== undefined &&
      (!Number.isFinite(keyFrameInterval) || keyFrameInterval <= 0)
    ) {
      throw new RangeError("Expected a positive finite key frame interval");
    }

    const settings = await probe(config);
    const canvas = new OffscreenCanvas(width, height);
    let exporter: GpuVideoExporter | undefined;
    let startupFailure: Error | undefined;

    const compositor = await GpuCompositor.create({
      canvas,
      onDeviceLost: (loss) => {
        const error = new Error(`WebGPU device lost: ${loss.message || loss.reason}`);

        if (exporter) exporter.fail(error);
        else startupFailure = error;
      },
    });

    if (!compositor) throw new Error("WebGPU compositor unavailable");

    try {
      if (startupFailure) throw startupFailure;
      exporter = new GpuVideoExporter(config, canvas, compositor, settings.codec);
      exporter.encoder.configure(settings);
      await exporter.output.start();
      exporter.check();

      return exporter;
    } catch (error) {
      if (exporter) exporter.dispose();
      else compositor.dispose();
      throw error;
    }
  }

  private fail(error: Error) {
    this.failure ??= error;
    this.wake?.();
  }

  private check() {
    if (this.failure) throw this.failure;

    if (this.disposed) throw new Error("Exporter disposed");
  }

  async encodeFrame(spec: GpuFrameSpec): Promise<void> {
    this.check();

    if (this.finishing || this.wake) throw new Error("Exporter is busy");
    const queued = performance.now();

    while (this.encoder.encodeQueueSize > 4) {
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = undefined;
      this.check();
    }

    const { width, height, fps } = this.config;
    const start = performance.now();

    if (!this.compositor.renderFrame(spec, width, height))
      throw new Error(`Failed to render frame ${this.frames}`);
    const rendered = performance.now();
    this.renderMs += rendered - start;
    const timestamp = Math.round((this.frames * 1_000_000) / fps);
    const duration = Math.round(((this.frames + 1) * 1_000_000) / fps) - timestamp;
    const interval = Math.max(1, Math.round(this.config.keyFrameInterval ?? fps * 2));
    const frame = new VideoFrame(this.canvas, { timestamp, duration });

    try {
      this.encoder.encode(frame, { keyFrame: this.frames % interval === 0 });
    } finally {
      frame.close();
    }

    this.frames++;
    this.encodeMs += start - queued + performance.now() - rendered;
  }

  async finish(): Promise<GpuExportResult> {
    this.check();

    if (this.finishing || this.wake) throw new Error("Exporter is busy");

    if (this.frames === 0) throw new Error("Cannot finalize empty MP4 with 0 frames");
    this.finishing = true;
    const start = performance.now();

    try {
      await this.encoder.flush();
    } catch (error) {
      await this.pendingMux;
      this.check();
      throw error;
    }

    await this.pendingMux;
    this.check();
    this.videoSource.close();
    await this.output.finalize();
    this.check();
    const end = performance.now();
    this.encodeMs += end - start;

    if (!this.target.buffer) throw new Error("No MP4 output");
    const bytes = new Uint8Array(this.target.buffer);

    return {
      bytes,
      stats: {
        framesEncoded: this.frames,
        totalRenderMs: this.renderMs,
        totalEncodeMs: this.encodeMs,
        avgRenderMs: this.renderMs / Math.max(1, this.frames),
        exportFps: (this.frames * 1000) / Math.max(0.001, end - this.started),
        byteLength: bytes.byteLength,
        codec: this.codec,
        adapter: this.compositor.adapterInfo,
      },
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.wake?.();

    if (this.encoder.state !== "closed") this.encoder.close();

    if (this.output.state === "started") void this.output.cancel().catch(() => {});
    this.compositor.dispose();
  }

  static async exportFrames(
    config: GpuExportConfig,
    count: number,
    frameAt: (index: number, device: GPUDevice) => GpuFrameSpec | Promise<GpuFrameSpec>,
  ): Promise<GpuExportResult> {
    if (!Number.isInteger(count) || count <= 0)
      throw new RangeError("Expected a positive integer frame count");
    const exporter = await GpuVideoExporter.create(config);

    try {
      for (let index = 0; index < count; index++)
        await exporter.encodeFrame(await frameAt(index, exporter.device));

      return await exporter.finish();
    } finally {
      exporter.dispose();
    }
  }
}
