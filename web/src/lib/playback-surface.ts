export interface SurfaceTarget {
  drawImage(source: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void;
}

export interface SurfaceContext extends SurfaceTarget {
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
}

export interface SurfaceCanvas {
  width: number;
  height: number;
  readonly image: CanvasImageSource;
  getContext(type: "2d", options: { alpha: false }): SurfaceContext | null;
}

export type SurfaceFactory = (width: number, height: number) => SurfaceCanvas | undefined;

const offscreen: SurfaceFactory = (width, height) => {
  if (typeof OffscreenCanvas === "undefined") return undefined;

  try {
    const canvas = new OffscreenCanvas(width, height);

    return {
      get width() {
        return canvas.width;
      },
      set width(value: number) {
        canvas.width = value;
      },
      get height() {
        return canvas.height;
      },
      set height(value: number) {
        canvas.height = value;
      },
      image: canvas,
      getContext: (type, options) => canvas.getContext(type, options),
    };
  } catch {
    return undefined;
  }
};

const drawCover = (
  ctx: SurfaceTarget,
  source: HTMLVideoElement | VideoFrame,
  width: number,
  height: number,
) => {
  const sw = "videoWidth" in source ? source.videoWidth : source.displayWidth;
  const sh = "videoHeight" in source ? source.videoHeight : source.displayHeight;
  const scale = Math.max(width / sw, height / sh);
  const w = sw * scale;
  const h = sh * scale;

  ctx.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
};

export class FrameSurface {
  #canvas: SurfaceCanvas | undefined;
  #context: SurfaceContext | null | undefined;
  #width = 0;
  #height = 0;

  constructor(private readonly create: SurfaceFactory = offscreen) {}

  draw(
    ctx: SurfaceTarget,
    source: HTMLVideoElement | VideoFrame,
    width: number,
    height: number,
    w: number,
    h: number,
  ) {
    if ("videoWidth" in source) {
      drawCover(ctx, source, width, height);

      return;
    }

    if (this.#width !== w || this.#height !== h) this.#resize(w, h);

    const canvas = this.#canvas;
    const context = this.#context;

    if (canvas === undefined || context === undefined || context === null) {
      drawCover(ctx, source, width, height);

      return;
    }

    context.setTransform(w / width, 0, 0, h / height, 0, 0);
    drawCover(context, source, width, height);
    ctx.drawImage(canvas.image, 0, 0, width, height);
  }

  dispose() {
    const canvas = this.#canvas;

    if (canvas !== undefined) {
      canvas.width = 0;
      canvas.height = 0;
    }

    this.#canvas = undefined;
    this.#context = undefined;
    this.#width = 0;
    this.#height = 0;
  }

  #resize(width: number, height: number) {
    const canvas = this.#canvas;

    if (canvas !== undefined) {
      canvas.width = width;
      canvas.height = height;
    } else {
      try {
        const created = this.create(width, height);

        if (created !== undefined) {
          this.#canvas = created;
          this.#context = created.getContext("2d", { alpha: false });
        }
      } catch {
        this.#canvas = undefined;
      }
    }

    this.#width = width;
    this.#height = height;
  }
}
