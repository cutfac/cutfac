export interface BarcodeSpec {
  readonly y: number;
  readonly columns: number;
  readonly threshold: number;
}

export interface OverlaySpec {
  readonly y: number;
  readonly originX: number;
  readonly stepX: number;
  readonly offset: number;
  readonly threshold: number;
}

export interface PointSpec {
  readonly x: number;
  readonly y: number;
}

export interface SamplerGeometry {
  readonly width: number;
  readonly height: number;
  readonly barcode?: BarcodeSpec;
  readonly overlay?: OverlaySpec;
  readonly flash: PointSpec;
  readonly redFlash?: ReadonlyArray<PointSpec>;
}

export interface CanvasSample {
  readonly t: number;
  readonly source: number | null;
  readonly overlay: number | null;
  readonly flash: boolean;
  readonly overlayFlash: boolean;
}

export interface PlaybackSampler {
  /** Queues GPU copies of the sampled pixels; never reads either canvas back. Throws if the sample cannot be stored. */
  capture(t: number, clock: number): void;
  /** After playback: one strip readback, decoded in capture order. */
  read(): Array<CanvasSample & { readonly clock: number }>;
}

const FLASH_LUMA = 180;

const RED_CHANNEL = 160;

const OTHER_CHANNEL = 96;

const MAX_LINES = 16384;

const MAX_BYTES = 64 * 1024 * 1024;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

const channel = (data: Uint8ClampedArray, offset: number) => data[offset] ?? 0;

const luma = (red: number, green: number, blue: number) =>
  0.299 * red + 0.587 * green + 0.114 * blue;

const blue = (red: number, green: number, blueValue: number, threshold: number) =>
  blueValue >= threshold && red <= OTHER_CHANNEL && green <= OTHER_CHANNEL;

const red = (redValue: number, green: number, blueValue: number, threshold: number) =>
  redValue >= threshold && green <= OTHER_CHANNEL && blueValue <= OTHER_CHANNEL;

interface Rect {
  readonly sx: number;
  readonly sy: number;
  readonly w: number;
  readonly dx: number;
}

interface Capture {
  readonly t: number;
  readonly clock: number;
  readonly width: number;
  readonly height: number;
}

const lineWidth = (geometry: SamplerGeometry) =>
  1 +
  (geometry.redFlash?.length ?? 0) +
  (geometry.barcode === undefined ? 0 : geometry.width) +
  (geometry.overlay === undefined ? 0 : geometry.width);

function rects(geometry: SamplerGeometry, width: number, height: number): Rect[] {
  if (width <= 0 || height <= 0) return [];

  const scaleX = width / geometry.width;
  const scaleY = height / geometry.height;
  const row = (y: number) => clamp(Math.round(y * scaleY), 0, height - 1);
  const column = (x: number) => clamp(Math.round(x * scaleX), 0, width - 1);
  const result: Rect[] = [];
  let dx = 0;

  if (geometry.barcode !== undefined) {
    result.push({ sx: 0, sy: row(geometry.barcode.y), w: width, dx });
    dx += geometry.width;
  }

  if (geometry.overlay !== undefined) {
    result.push({ sx: 0, sy: row(geometry.overlay.y), w: width, dx });
    dx += geometry.width;
  }

  for (const point of [geometry.flash, ...(geometry.redFlash ?? [])]) {
    result.push({ sx: column(point.x), sy: row(point.y), w: 1, dx });
    dx++;
  }

  return result;
}

function decode(
  geometry: SamplerGeometry,
  data: Uint8ClampedArray,
  at: number,
  width: number,
): Omit<CanvasSample, "t"> {
  const scaleX = width / geometry.width;
  let dx = 0;
  let source: number | null = null;
  let overlay: number | null = null;

  if (geometry.barcode !== undefined) {
    const { columns, threshold } = geometry.barcode;
    let frame = 0;

    for (let column = 0; column < columns; column++) {
      const x = clamp(
        Math.floor((((column + 0.5) * geometry.width) / columns) * scaleX),
        0,
        width - 1,
      );

      const offset = at + (dx + x) * 4;

      if (
        luma(channel(data, offset), channel(data, offset + 1), channel(data, offset + 2)) >
        threshold
      )
        frame |= 1 << column;
    }

    source = frame;
    dx += geometry.width;
  }

  if (geometry.overlay !== undefined) {
    const spec = geometry.overlay;
    let left: number | undefined;

    for (let x = 0; x < width; x++) {
      const offset = at + (dx + x) * 4;

      if (
        blue(
          channel(data, offset),
          channel(data, offset + 1),
          channel(data, offset + 2),
          spec.threshold,
        )
      ) {
        left = x / scaleX;
        break;
      }
    }

    if (left !== undefined && spec.stepX !== 0)
      overlay = Math.round((left - spec.originX) / spec.stepX) + spec.offset;

    dx += geometry.width;
  }

  const flashAt = at + dx * 4;

  const flash =
    luma(channel(data, flashAt), channel(data, flashAt + 1), channel(data, flashAt + 2)) >=
    FLASH_LUMA;

  dx++;
  let overlayFlash = false;

  for (let index = 0; index < (geometry.redFlash?.length ?? 0); index++) {
    const offset = at + (dx + index) * 4;

    if (
      red(channel(data, offset), channel(data, offset + 1), channel(data, offset + 2), RED_CHANNEL)
    ) {
      overlayFlash = true;
      break;
    }
  }

  return { source, overlay, flash, overlayFlash };
}

export function createPlaybackSampler(
  canvas: HTMLCanvasElement,
  geometry: SamplerGeometry,
  capacity: number,
): PlaybackSampler {
  const line = lineWidth(geometry);

  // Verification-only bound for the built-in parity fixtures (≤ 8 s of 1080-px-wide rows at up to 240 Hz ≈ 13–23 MiB).
  const bytes = line * capacity * 4 * 2;

  if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_LINES || bytes > MAX_BYTES)
    throw new Error(
      `Playback sampler cannot hold ${capacity} lines of ${line}px (limit ${MAX_LINES} lines, ${MAX_BYTES} bytes)`,
    );

  if (typeof OffscreenCanvas === "undefined")
    throw new Error("Playback sampler requires OffscreenCanvas");

  const strip = new OffscreenCanvas(line, capacity).getContext("2d");

  if (strip === null) throw new Error("Playback sampler could not open its strip context");

  strip.imageSmoothingEnabled = false;

  const stage = canvas.getContext("2d", { alpha: false });
  const records: Capture[] = [];

  return {
    capture(t, clock) {
      if (records.length === capacity)
        throw new Error(`Playback sampler filled its ${capacity} lines`);

      const live = stage !== null && canvas.width > 0 && canvas.height > 0;
      const width = live ? canvas.width : 0;
      const height = live ? canvas.height : 0;

      if (width > geometry.width)
        throw new Error(
          `Preview canvas ${width}px is wider than the sampled film width ${geometry.width}px`,
        );

      for (const rect of rects(geometry, width, height))
        strip.drawImage(canvas, rect.sx, rect.sy, rect.w, 1, rect.dx, records.length, rect.w, 1);

      records.push({ t, clock, width, height });
    },
    read() {
      if (records.length === 0) return [];

      if (strip.isContextLost()) throw new Error("Playback sampler strip lost its context");

      const { data } = strip.getImageData(0, 0, line, records.length);

      if (data.length !== line * records.length * 4)
        throw new Error(
          `Playback sampler strip returned ${data.length} bytes for ${records.length} lines`,
        );

      return records.map((record, index) => {
        if (record.width === 0)
          return {
            t: record.t,
            clock: record.clock,
            source: null,
            overlay: null,
            flash: false,
            overlayFlash: false,
          };

        const at = index * line * 4;

        for (const rect of rects(geometry, record.width, record.height))
          for (let x = 0; x < rect.w; x++)
            // The stage is opaque, so a copied pixel always reads alpha 255; 0 means the copy never landed.
            if ((data[at + (rect.dx + x) * 4 + 3] ?? 0) !== 255)
              throw new Error(`Playback sampler line ${index} was not copied`);

        return { t: record.t, clock: record.clock, ...decode(geometry, data, at, record.width) };
      });
    },
  };
}
