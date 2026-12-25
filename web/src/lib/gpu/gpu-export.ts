import {
  BufferTarget,
  EncodedPacket,
  EncodedVideoPacketSource,
  Mp4OutputFormat,
  Output,
} from "mediabunny";

import { GPU_SEGMENT_BYTES, GPU_SEGMENT_TOO_LARGE } from "../../../../src/gpuProtocol.ts";
import { GpuCompositor } from "./gpu-compositor";
import type { GpuAdapterSummary, GpuFrameSpec } from "./gpu-types";

const timestampAt = (frame: number, fps: number) => Math.round((frame * 1_000_000) / fps);

const keyInterval = ({ keyFrameInterval, fps }: GpuExportConfig) =>
  Math.max(1, Math.round(keyFrameInterval ?? fps * 2));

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
  readonly profile: string;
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

// H.264 Annex A: level_idc, macroblocks/frame, macroblocks/second, baseline Mbit/s.
const avcLevels = [
  ["1f", 3600, 108000, 14],
  ["20", 5120, 216000, 20],
  ["28", 8192, 245760, 20],
  ["29", 8192, 245760, 50],
  ["2a", 8704, 522240, 50],
  ["32", 22080, 589824, 135],
  ["33", 36864, 983040, 240],
  ["34", 36864, 2073600, 240],
  ["3c", 139264, 4177920, 240],
  ["3d", 139264, 8355840, 480],
  ["3e", 139264, 16711680, 800],
] as const;

function orderedAvcCodecs(config: GpuExportConfig, bitrate: number) {
  const columns = Math.ceil(config.width / 16);
  const rows = Math.ceil(config.height / 16);
  const blocks = columns * rows;

  const levels = avcLevels.filter(
    ([, size, rate, mbps]) =>
      blocks <= size &&
      Math.max(columns, rows) ** 2 <= 8 * size &&
      blocks * config.fps <= rate &&
      bitrate <= mbps * 1_000_000,
  );

  // The stream-copy mux requires PTS = DTS. Neither baseline profile permits B slices.
  return ["42e0", "4200"].flatMap((profile) => levels.map(([level]) => `avc1.${profile}${level}`));
}

async function encoderSettings(config: GpuExportConfig): Promise<VideoEncoderConfig> {
  if (!globalThis.VideoEncoder) throw new Error("WebCodecs video encoding unavailable");

  if (!globalThis.VideoFrame) throw new Error("WebCodecs video frames unavailable");
  const { width, height, fps, keyFrameInterval } = config;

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

  if (config.codec !== undefined && !/^avc[13]\./i.test(config.codec)) {
    throw new RangeError("Expected an AVC codec");
  }

  if (
    keyFrameInterval !== undefined &&
    (!Number.isFinite(keyFrameInterval) || keyFrameInterval <= 0)
  ) {
    throw new RangeError("Expected a positive finite key frame interval");
  }

  const bitrate = config.bitrate ?? Math.max(1_000_000, Math.round(width * height * fps * 0.16));

  if (!Number.isFinite(bitrate) || bitrate <= 0) {
    throw new RangeError("Expected a positive finite bitrate");
  }

  const codecs = orderedAvcCodecs(config, bitrate);

  if (config.codec) codecs.unshift(config.codec);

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
        latencyMode: "quality",
        avc: { format: "avc" },
        bitrate,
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

async function prepare(config: GpuExportConfig, onDeviceLost?: (info: GPUDeviceLostInfo) => void) {
  const settings = await encoderSettings(config);
  const canvas = new OffscreenCanvas(config.width, config.height);
  const compositor = await GpuCompositor.create({ canvas, ...(onDeviceLost && { onDeviceLost }) });

  if (!compositor) throw new Error("WebGPU compositor unavailable");

  try {
    const { maxTextureDimension2D, maxBufferSize, minUniformBufferOffsetAlignment } =
      compositor.device.limits;

    if (Math.max(config.width, config.height) > maxTextureDimension2D)
      throw new Error("Frame exceeds WebGPU texture limits");

    const descriptor = JSON.stringify({
      renderer: "cutfac-webgpu-avc-v1",
      engine: navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0],
      settings,
      keyInterval: keyInterval(config),
      adapter: compositor.adapterInfo,
      format: compositor.format,
      maxTextureDimension2D,
      maxBufferSize,
      minUniformBufferOffsetAlignment,
    });

    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(descriptor));

    const profile = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join(
      "",
    );

    if (compositor.isLost) throw new Error("WebGPU device lost during startup");

    return { settings, canvas, compositor, profile };
  } catch (error) {
    compositor.dispose();
    throw error;
  }
}

export async function probeGpuProfile(config: GpuExportConfig): Promise<string> {
  const { compositor, profile } = await prepare(config);
  compositor.dispose();

  return profile;
}

export class GpuVideoExporter {
  private readonly target = new BufferTarget();
  private readonly output = new Output({
    format: new Mp4OutputFormat({ fastStart: false }),
    target: this.target,
  });
  private readonly videoSource = new EncodedVideoPacketSource("avc");
  private readonly encoder: VideoEncoder;
  private pendingMux = Promise.resolve();
  private failure: Error | undefined;
  private wake: (() => void) | undefined;
  private disposed = false;
  private finishing = false;
  private gpuScopes = 0;
  private frames = 0;
  private packets = 0;
  private payloadBytes = 0;
  private renderMs = 0;
  private encodeMs = 0;
  private readonly started = performance.now();

  private constructor(
    private readonly config: GpuExportConfig,
    private readonly canvas: OffscreenCanvas,
    private readonly compositor: GpuCompositor,
    private readonly codec: string,
    private readonly profile: string,
  ) {
    this.output.addVideoTrack(this.videoSource, { frameRate: config.fps });
    this.encoder = new VideoEncoder({
      error: (error) => this.fail(error),
      output: (chunk, meta) => {
        if (this.failure || this.disposed) return;
        const index = this.packets++;

        if (chunk.timestamp !== timestampAt(index, config.fps))
          return this.fail(new Error(`AVC encoder dropped or reordered frame ${index}`));
        this.payloadBytes += chunk.byteLength;

        if (this.payloadBytes > GPU_SEGMENT_BYTES)
          return this.fail(new RangeError(GPU_SEGMENT_TOO_LARGE));

        if (index === 0 && (chunk.type !== "key" || !meta?.decoderConfig?.description?.byteLength))
          return this.fail(
            new Error("AVC segment requires an initial key frame and decoder configuration"),
          );
        this.pendingMux = this.pendingMux
          .then(async () => {
            if (this.failure || this.disposed) return;

            const packet = EncodedPacket.fromEncodedChunk(chunk).clone({
              timestamp: index / config.fps,
              duration: 1 / config.fps,
            });

            await this.videoSource.add(packet, meta);
          })
          .catch((error) => this.fail(error instanceof Error ? error : new Error(String(error))));
      },
    });
    this.encoder.ondequeue = () => {
      if (!this.finishing) this.wake?.();
    };
  }

  get device(): GPUDevice {
    this.check();

    return this.compositor.device;
  }

  static async create(config: GpuExportConfig): Promise<GpuVideoExporter> {
    let exporter: GpuVideoExporter | undefined;

    const { settings, canvas, compositor, profile } = await prepare(config, (loss) => {
      exporter?.fail(new Error(`WebGPU device lost: ${loss.message || loss.reason}`));
    });

    try {
      exporter = new GpuVideoExporter(config, canvas, compositor, settings.codec, profile);
      const { device } = compositor;
      device.addEventListener("uncapturederror", exporter.onGpuError);

      // The dedicated device also renders 3D layers between calls to encodeFrame.
      for (const filter of ["internal", "out-of-memory", "validation"] as const) {
        device.pushErrorScope(filter);
        exporter.gpuScopes++;
      }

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

  private readonly onGpuError = (event: GPUUncapturedErrorEvent) => {
    this.fail(new Error(`WebGPU export failed: ${event.error.message}`));
  };

  private async closeGpuScopes() {
    const count = this.gpuScopes;
    this.gpuScopes = 0;
    const { device } = this.compositor;
    const errors = await Promise.all(Array.from({ length: count }, () => device.popErrorScope()));

    for (const error of errors) {
      if (error) this.fail(new Error(`WebGPU export failed: ${error.message}`));
    }
  }

  private check() {
    if (this.failure) throw this.failure;

    if (this.disposed) throw new Error("Exporter disposed");
  }

  async encodeFrame(spec: GpuFrameSpec): Promise<void> {
    this.check();

    if (this.finishing || this.wake) throw new Error("Exporter is busy");
    const queued = performance.now();

    while (this.encoder.encodeQueueSize > 1) {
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
    const timestamp = timestampAt(this.frames, fps);
    const duration = timestampAt(this.frames + 1, fps) - timestamp;
    const interval = keyInterval(this.config);
    const frame = new VideoFrame(this.canvas, { timestamp, duration });

    try {
      this.encoder.encode(frame, { keyFrame: this.frames % interval === 0 });
    } finally {
      frame.close();
    }

    this.frames++;
    await this.pendingMux;
    this.check();
    this.encodeMs += start - queued + performance.now() - rendered;
  }

  async finish(): Promise<GpuExportResult> {
    this.check();

    if (this.finishing || this.wake) throw new Error("Exporter is busy");

    if (this.frames === 0) throw new Error("Cannot finalize empty MP4 with 0 frames");
    this.finishing = true;
    const start = performance.now();

    try {
      const interrupted = Promise.withResolvers<void>();
      this.wake = interrupted.resolve;
      await Promise.race([
        interrupted.promise,
        Promise.all([
          this.closeGpuScopes(),
          this.compositor.device.queue.onSubmittedWorkDone(),
          this.encoder.flush(),
        ]),
      ]);
    } catch (error) {
      await this.pendingMux;
      this.check();
      throw error;
    } finally {
      this.wake = undefined;
    }

    await this.pendingMux;
    this.check();

    if (this.packets !== this.frames) throw new Error("AVC encoder dropped frames");
    this.videoSource.close();
    await this.output.finalize();
    this.check();
    const end = performance.now();
    this.encodeMs += end - start;

    if (!this.target.buffer) throw new Error("No MP4 output");

    if (this.target.buffer.byteLength > GPU_SEGMENT_BYTES)
      throw new RangeError(GPU_SEGMENT_TOO_LARGE);
    const bytes = new Uint8Array(this.target.buffer);

    return {
      bytes,
      stats: {
        profile: this.profile,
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
    this.compositor.device.removeEventListener("uncapturederror", this.onGpuError);

    if (this.gpuScopes) void this.closeGpuScopes().catch(() => {});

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
