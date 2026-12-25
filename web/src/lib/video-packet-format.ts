import { MP4, QTFF, WEBM, type InputFormat, type InputVideoTrack } from "mediabunny";

import { EXACT_BYTES_LIMIT, EXACT_FRAME_LIMIT, MAX_FRAME_BYTES } from "./playback-protocol.ts";

export interface PacketFormat {
  readonly config: VideoDecoderConfig;
  readonly bytes: number;
  readonly skipDisposable: boolean;
  readonly rotation: number;
  readonly flip: boolean;
  readonly displayWidth: number;
  readonly displayHeight: number;
}

function avcLength(config: VideoDecoderConfig) {
  const header = config.description;

  if (!header || !/^avc[13]\.[0-9a-f]{6}$/i.test(config.codec)) return;

  const avc = ArrayBuffer.isView(header)
    ? new Uint8Array(header.buffer, header.byteOffset, header.byteLength)
    : new Uint8Array(header);

  if (avc.length < 7 || avc[0] !== 1) return;
  const length = avc[4];

  if (length === 0xfc || length === 0xfd || length === 0xff) return (length & 3) + 1;
}

function inBounds(width: number, height: number) {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    Math.max(width, height) <= 3840 &&
    Math.min(width, height) <= 2160
  );
}

const padded = (size: number) => Math.ceil(size / 64) * 64;

async function supported(config: VideoDecoderConfig, uhd: boolean) {
  const preferred = uhd ? "prefer-hardware" : "prefer-software";
  const preferences: HardwarePreference[] = [preferred, "no-preference"];

  for (const hardwareAcceleration of preferences) {
    const candidate = {
      ...config,
      hardwareAcceleration,
      optimizeForLatency: uhd && /^avc[13]\.42/i.test(config.codec),
    };

    try {
      if ((await VideoDecoder.isConfigSupported(candidate)).supported) return candidate;
    } catch {
      continue;
    }
  }
}

export async function packetFormat(format: InputFormat, track: InputVideoTrack) {
  if (!globalThis.VideoDecoder || !globalThis.EncodedVideoChunk || !globalThis.VideoFrame) return;
  const codec = await track.getCodec();
  const avc = (format === MP4 || format === QTFF) && codec === "avc";

  if (!avc && !(format === WEBM && codec === "vp9")) return;

  if (await track.canBeTransparent()) return;
  const config = await track.getDecoderConfig();

  if (!config?.codedWidth || !config.codedHeight) return;
  const { codedWidth, codedHeight } = config;
  const length = avc ? avcLength(config) : undefined;

  if (avc ? !length : !/^vp09(?:\.\d{2}){3}(?:(?:\.\d{2}){5})?$/.test(config.codec)) return;
  const displayWidth = await track.getSquarePixelWidth();
  const displayHeight = await track.getSquarePixelHeight();

  if (!inBounds(codedWidth, codedHeight) || !inBounds(displayWidth, displayHeight)) return;

  const uhd = codedWidth * codedHeight * 4 > EXACT_BYTES_LIMIT / EXACT_FRAME_LIMIT;
  // Chromium's software decoders include stride padding (a 240-wide VP9 frame can be 320 wide).
  const raster = padded(codedWidth + (uhd ? 0 : 64)) * padded(codedHeight);
  const bytes = 4 * Math.max(raster, displayWidth * displayHeight);

  if (bytes > MAX_FRAME_BYTES) return;
  const rotation = await track.getRotation();
  const flip = await track.getFlip();
  const [a, b, u, c, d, v, , , w] = await track.getTransformationMatrix();

  // Mediabunny snaps the rotation to a quarter turn. Don't silently snap a shear or arbitrary angle.
  if (
    u !== 0 ||
    v !== 0 ||
    w !== 1 ||
    Math.abs(a) + Math.abs(b) !== 1 ||
    a * b !== 0 ||
    Math.abs(c) + Math.abs(d) !== 1 ||
    c * d !== 0 ||
    a * c + b * d !== 0 ||
    ((rotation !== 0 || flip) && !globalThis.OffscreenCanvas)
  )
    return;

  const accepted = await supported(config, uhd);

  if (!accepted) return;

  return {
    config: accepted,
    bytes,
    skipDisposable: avc && length === 4,
    rotation,
    flip,
    displayWidth,
    displayHeight,
  };
}

// Chromium can report rotated dimensions on a metadata wrapper without drawing the oriented pixels.
export function orientationSurface(format: PacketFormat) {
  const { rotation, flip, displayWidth, displayHeight } = format;

  if (!rotation && !flip) return;
  const swap = rotation % 180 !== 0;

  const canvas = new OffscreenCanvas(
    swap ? displayHeight : displayWidth,
    swap ? displayWidth : displayHeight,
  );

  const ctx = canvas.getContext("2d", { colorSpace: "srgb", alpha: false });

  if (!ctx) throw new Error("Video orientation unavailable");
  ctx.translate(canvas.width / 2, canvas.height / 2);

  if (flip) ctx.scale(-1, 1);
  ctx.rotate((rotation * Math.PI) / 180);

  return ctx;
}

export function displayFrame(
  frame: VideoFrame,
  format: PacketFormat,
  surface?: OffscreenCanvasRenderingContext2D,
) {
  const { displayWidth, displayHeight } = format;

  if (frame.codedWidth * frame.codedHeight * 4 > format.bytes)
    throw new Error(
      `Decoded ${frame.codedWidth}x${frame.codedHeight} exceeds ${format.bytes} byte reservation`,
    );

  if (!surface && frame.displayWidth === displayWidth && frame.displayHeight === displayHeight)
    return frame;

  const { timestamp, duration } = frame;

  if (surface) {
    surface.drawImage(frame, -displayWidth / 2, -displayHeight / 2, displayWidth, displayHeight);
    frame.close();
  }

  const result = surface
    ? new VideoFrame(surface.canvas, { timestamp, ...(duration !== null && { duration }) })
    : new VideoFrame(frame, { displayWidth, displayHeight });

  if (
    result.timestamp !== timestamp ||
    result.codedWidth * result.codedHeight * 4 > format.bytes ||
    result.displayWidth !== (surface?.canvas.width ?? displayWidth) ||
    result.displayHeight !== (surface?.canvas.height ?? displayHeight)
  ) {
    result.close();
    throw new Error("Unsupported video display transform");
  }

  if (!surface) frame.close();

  return result;
}
