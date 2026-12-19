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

export interface CanvasSampler {
  sample(t: number): CanvasSample;
}

const FLASH_LUMA = 180;

const RED_CHANNEL = 160;

const OTHER_CHANNEL = 96;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

const channel = (data: Uint8ClampedArray, offset: number) => data[offset] ?? 0;

const luma = (red: number, green: number, blue: number) =>
  0.299 * red + 0.587 * green + 0.114 * blue;

const blue = (red: number, green: number, blueValue: number, threshold: number) =>
  blueValue >= threshold && red <= OTHER_CHANNEL && green <= OTHER_CHANNEL;

const red = (redValue: number, green: number, blueValue: number, threshold: number) =>
  redValue >= threshold && green <= OTHER_CHANNEL && blueValue <= OTHER_CHANNEL;

export function createCanvasSampler(
  canvas: HTMLCanvasElement,
  geometry: SamplerGeometry,
): CanvasSampler {
  const context = canvas.getContext("2d", { alpha: false });

  return {
    sample(t) {
      const width = canvas.width;
      const height = canvas.height;

      if (context === null || width === 0 || height === 0)
        return { t, source: null, overlay: null, flash: false, overlayFlash: false };

      const scaleX = width / geometry.width;
      const scaleY = height / geometry.height;
      let source: number | null = null;
      let overlay: number | null = null;

      if (geometry.barcode !== undefined) {
        const { columns, threshold, y } = geometry.barcode;
        const rowY = clamp(Math.round(y * scaleY), 0, height - 1);
        const row = context.getImageData(0, rowY, width, 1).data;
        let frame = 0;

        for (let column = 0; column < columns; column++) {
          const x = clamp(
            Math.floor((((column + 0.5) * geometry.width) / columns) * scaleX),
            0,
            width - 1,
          );

          const offset = x * 4;

          if (
            luma(channel(row, offset), channel(row, offset + 1), channel(row, offset + 2)) >
            threshold
          )
            frame |= 1 << column;
        }

        source = frame;
      }

      if (geometry.overlay !== undefined) {
        const spec = geometry.overlay;
        const rowY = clamp(Math.round(spec.y * scaleY), 0, height - 1);
        const row = context.getImageData(0, rowY, width, 1).data;
        let left: number | undefined;

        for (let x = 0; x < width; x++) {
          const offset = x * 4;

          if (
            blue(
              channel(row, offset),
              channel(row, offset + 1),
              channel(row, offset + 2),
              spec.threshold,
            )
          ) {
            left = x / scaleX;
            break;
          }
        }

        if (left !== undefined && spec.stepX !== 0)
          overlay = Math.round((left - spec.originX) / spec.stepX) + spec.offset;
      }

      const flashX = clamp(Math.round(geometry.flash.x * scaleX), 0, width - 1);
      const flashY = clamp(Math.round(geometry.flash.y * scaleY), 0, height - 1);
      const centre = context.getImageData(flashX, flashY, 1, 1).data;
      const flash = luma(channel(centre, 0), channel(centre, 1), channel(centre, 2)) >= FLASH_LUMA;
      let overlayFlash = false;

      for (const probe of geometry.redFlash ?? []) {
        const x = clamp(Math.round(probe.x * scaleX), 0, width - 1);
        const y = clamp(Math.round(probe.y * scaleY), 0, height - 1);
        const pixel = context.getImageData(x, y, 1, 1).data;

        if (red(channel(pixel, 0), channel(pixel, 1), channel(pixel, 2), RED_CHANNEL)) {
          overlayFlash = true;
          break;
        }
      }

      return { t, source, overlay, flash, overlayFlash };
    },
  };
}

export function sampleOnAnimationFrames(
  canvas: HTMLCanvasElement,
  geometry: SamplerGeometry,
  onSample: (sample: CanvasSample) => boolean | void,
): () => void {
  const sampler = createCanvasSampler(canvas, geometry);
  let frame = 0;
  let stopped = false;

  const tick = (stamp: number) => {
    if (stopped) return;

    if (onSample(sampler.sample(stamp)) === false) {
      stopped = true;

      return;
    }

    frame = requestAnimationFrame(tick);
  };

  frame = requestAnimationFrame(tick);

  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
  };
}
