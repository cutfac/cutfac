import { sourceUrl, type LiveFilm } from "./composition-clip.ts";
import {
  CompositionGpuSurface,
  drawCompositionPoster,
  type CompositionPaintInput,
} from "./composition-gpu.ts";
import { drawLayer } from "./composition-paint.ts";
import { CompositionScenes } from "./composition-scene3d.ts";
import { FrameSurface } from "./playback-surface.ts";
import type { PaintWindow } from "./playback-window.ts";
import { drawScrubFrame } from "./scrub-preview.ts";

type PlaybackPicture = Omit<CompositionPaintInput, "video"> & { readonly video?: VideoFrame };

export type PreviewFailure = "assetError" | "gpuUnavailable" | "gpuError" | "scene3dError";

function playbackPicture(input: CompositionPaintInput): PlaybackPicture | undefined {
  const { video, ...picture } = input;

  if (!video) return picture;

  try {
    return { ...picture, video: "clone" in video ? video.clone() : new VideoFrame(video) };
  } catch {
    return undefined;
  }
}

export class CompositionPreviewPaint {
  readonly #surface = new FrameSurface();
  #gpu: CompositionGpuSurface | undefined;
  #scenes: CompositionScenes | undefined;
  #pending: AbortController | undefined;
  #retiring = false;
  #textures: ReadonlyMap<string, GPUTexture> | undefined;
  #view: PaintWindow | undefined;
  #frame = -1;
  #playing = false;
  #failure: "scene3dError" | "gpuError" | undefined;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly budget: number,
    private readonly repaint: () => void,
  ) {}

  poster(still: OffscreenCanvas) {
    return drawCompositionPoster(this.#gpu, this.canvas, still);
  }

  get failed() {
    return this.failure !== undefined;
  }

  get failure(): PreviewFailure | undefined {
    if (this.#view?.gpu && this.#gpu?.backend === "2d")
      return globalThis.navigator?.gpu && globalThis.OffscreenCanvas
        ? "gpuError"
        : "gpuUnavailable";

    return this.#failure;
  }

  sourceReady() {
    if (this.#failure === "gpuError") this.#failure = undefined;
  }

  select(view: PaintWindow, frame: number, playing: boolean, advancing: boolean) {
    const next = this.#view !== view;
    const moved = this.#frame !== frame;
    const continuous = playing && this.#playing && advancing && this.#frame < frame;

    if (next || (moved && !continuous) || (this.#playing && !playing)) this.#pending?.abort();

    if (next || moved) {
      this.#textures = undefined;
      this.#failure = undefined;
    }

    if (!view.scene3d && this.#scenes) this.#releaseScenes();
    this.#view = view;
    this.#frame = frame;
    this.#playing = playing;

    if (view.gpu)
      this.#gpu ??= new CompositionGpuSurface(this.canvas, this.#deviceChanged, this.budget);
  }

  #deviceChanged = () => {
    if (!this.#gpu?.device) this.#releaseScenes();

    if (this.#view?.gpu) this.repaint();
  };

  #releaseScenes() {
    this.#pending?.abort();
    this.#pending = undefined;
    this.#textures = undefined;
    const scenes = this.#scenes;
    this.#scenes = undefined;

    if (!scenes) return;
    this.#retiring = true;
    void scenes
      .dispose()
      .catch(() => {})
      .then(() => {
        this.#retiring = false;

        if (this.#view?.scene3d) this.repaint();
      });
  }

  async #renderScenes(
    doc: LiveFilm,
    view: PaintWindow,
    device: GPUDevice,
    frame: number,
    snapshot: PlaybackPicture | undefined,
  ) {
    const control = new AbortController();
    const release = () => snapshot?.video?.close();

    if (snapshot?.video) control.signal.addEventListener("abort", release, { once: true });
    this.#pending = control;
    this.#scenes ??= new CompositionScenes();

    try {
      const textures = await this.#scenes.render(
        device,
        view.shot.scene,
        frame,
        doc.film.fps,
        (src) => sourceUrl(doc, src),
        control.signal,
      );

      if (control.signal.aborted) return;

      if (this.#frame === frame) this.#textures = textures;
      // Playback may have advanced during a draw. Present that complete picture, not
      // its textures on a newer video frame, and never acknowledge it as the new target.
      else if (snapshot) this.#gpu?.render({ ...snapshot, textures });
    } catch {
      if (!control.signal.aborted && this.#frame === frame) this.#failure = "scene3dError";
    } finally {
      control.signal.removeEventListener("abort", release);

      if (!control.signal.aborted) release();

      if (this.#pending === control) {
        this.#pending = undefined;
        this.repaint();
      }
    }
  }

  render(doc: LiveFilm, input: CompositionPaintInput, rememberVideo: () => void): boolean {
    const view = this.#view;

    if (!view || this.failed) return false;

    if (!view.gpu) return this.#draw2d(input, rememberVideo);
    const device = this.#gpu?.device;

    if (!device || !this.#gpu) return false;

    if (view.scene3d && !this.#textures) {
      if (!this.#pending && !this.#retiring)
        void this.#renderScenes(
          doc,
          view,
          device,
          input.frame,
          this.#playing ? playbackPicture(input) : undefined,
        );

      return false;
    }

    const rendered = this.#gpu.render(
      this.#textures ? { ...input, textures: this.#textures } : input,
    );

    if (!rendered) this.#failure = "gpuError";

    return rendered;
  }

  #draw2d(input: CompositionPaintInput, rememberVideo: () => void) {
    const { canvas } = this;
    const ctx = canvas.getContext("2d", { alpha: false });

    if (!ctx) return false;
    const { width, height, pixelWidth: w, pixelHeight: h, video, cached, scrub, fade } = input;

    if (canvas.width !== w) canvas.width = w;

    if (canvas.height !== h) canvas.height = h;
    ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
    ctx.fillStyle = input.scene.background;
    ctx.fillRect(0, 0, width, height);

    if (cached) ctx.drawImage(cached, 0, 0, width, height);
    else if (scrub) drawScrubFrame(ctx, scrub, width, height);
    else if (video) {
      this.#surface.draw(ctx, video, width, height, w, h);
      rememberVideo();
    }

    for (const entry of input.layers) {
      const bitmap = entry.asset ? input.getBitmap(entry.asset.key) : undefined;
      drawLayer(ctx, entry, input.frame, width, bitmap);
    }

    if (fade < 1) {
      ctx.fillStyle = "#000";
      ctx.globalAlpha = 1 - fade;
      ctx.fillRect(0, 0, width, height);
      ctx.globalAlpha = 1;
    }

    return true;
  }

  retry() {
    this.#releaseScenes();
    this.#gpu?.retry();
    this.#failure = undefined;
  }

  dispose() {
    this.#view = undefined;
    this.#releaseScenes();
    this.#gpu?.dispose();
    this.#surface.dispose();
  }
}
