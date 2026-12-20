export interface SurfaceTarget {
  drawImage(source: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void;
}

export interface SurfaceContext extends SurfaceTarget {
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
}

export interface SurfaceCanvas {
  readonly width: number;
  readonly height: number;
  readonly image: CanvasImageSource;
  getContext(type: "2d", options: { alpha: false }): SurfaceContext | null;
}

export type SurfaceFactory = (width: number, height: number) => SurfaceCanvas | undefined;

const offscreen: SurfaceFactory = (width, height) => {
  if (typeof OffscreenCanvas === "undefined") return undefined;
  const canvas = new OffscreenCanvas(width, height);

  return {
    width,
    height,
    image: canvas,
    getContext: (type, options) => canvas.getContext(type, options),
  };
};

const drawCover = (ctx: SurfaceTarget, source: VideoFrame, width: number, height: number) => {
  const sw = source.displayWidth;
  const sh = source.displayHeight;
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
    source: VideoFrame,
    width: number,
    height: number,
    w: number,
    h: number,
  ) {
    let canvas = this.#canvas;
    let context = this.#context;

    if (canvas === undefined || this.#width !== w || this.#height !== h) {
      canvas = this.create(w, h);
      this.#canvas = canvas;
      this.#width = w;
      this.#height = h;
      context = canvas?.getContext("2d", { alpha: false });
      this.#context = context;
    }

    if (canvas === undefined || context === undefined || context === null) {
      drawCover(ctx, source, width, height);

      return;
    }

    context.setTransform(w / width, 0, 0, h / height, 0, 0);
    drawCover(context, source, width, height);
    ctx.drawImage(canvas.image, 0, 0, width, height);
  }
}
