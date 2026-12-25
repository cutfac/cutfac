import { Equal } from "effect";

import { ScenePacing } from "./comparison-scene-timing.ts";
import { sourceUrl, type LiveFilm } from "./composition-clip.ts";
import {
  CompositionGpuSurface,
  drawCompositionPoster,
  type CompositionPaintInput,
} from "./composition-gpu.ts";
import { drawLayer } from "./composition-paint.ts";
import { CompositionScenes, evaluateScene3DLayer } from "./composition-scene3d.ts";
import { PreviewPressure } from "./gpu/gpu-preview-resources.ts";
import { FrameSurface } from "./playback-surface.ts";
import type { PaintWindow } from "./playback-window.ts";
import type { Loop } from "./playerState.ts";
import type { PreviewRole } from "./preview-priority.ts";
import { PreviewQuality } from "./preview-quality.ts";
import { drawScrubFrame } from "./scrub-preview.ts";

type PlaybackPicture = Omit<CompositionPaintInput, "video"> & { readonly video?: VideoFrame };

export type PreviewFailure = "assetError" | "gpuUnavailable" | "gpuError" | "scene3dError";

interface Panels {
  doc: LiveFilm;
  view: PaintWindow;
  at: number;
  scale: number;
  textures: ReadonlyMap<string, GPUTexture>;
}

function panelsAt(doc: LiveFilm, view: PaintWindow, frame: number) {
  const url = (src: string) => sourceUrl(doc, src);

  return view.layers.flatMap(({ layer, span }) =>
    layer.kind === "scene3d"
      ? [[layer.id, evaluateScene3DLayer(layer, span, frame, doc.film.fps, url)]]
      : [],
  );
}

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
  #waiting: AbortController | undefined;
  #retrying = false;
  #idle: ReturnType<typeof setTimeout> | undefined;
  #retiring = false;
  #panels: Panels | undefined;
  #sceneMs = 0;
  readonly #pacing = new ScenePacing();
  #at = -1;
  readonly #quality = new PreviewQuality();
  #view: PaintWindow | undefined;
  #frame = -1;
  #playing = false;
  #failure: "scene3dError" | "gpuError" | undefined;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly budget: number,
    private readonly repaint: () => void,
    private readonly role: PreviewRole = "playhead",
    private readonly loop: () => Loop | undefined = () => undefined,
  ) {}

  poster(still: OffscreenCanvas) {
    return drawCompositionPoster(this.#gpu, this.canvas, still);
  }

  get failed() {
    return this.failure !== undefined;
  }

  get failure(): PreviewFailure | undefined {
    if (this.#view?.gpu && this.#quality.failed) return "gpuError";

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
    clearTimeout(this.#idle);
    const at = view.shot.from + frame;
    const next = this.#view !== view;
    const moved = this.#frame !== frame || this.#at !== at;
    const held = this.#panels?.at ?? -1;

    // A comparison pane keeps its scene work round a loop: playback reaches those frames again.
    const around =
      this.role === "comparison" && moved
        ? this.#pacing.move(at, playing && this.#playing && !next, advancing, held)
        : undefined;

    const continuous =
      around !== undefined || (playing && this.#playing && advancing && this.#frame < frame);

    if (next || (moved && !continuous) || (this.#playing && !playing)) {
      this.#pending?.abort();
      this.#cancelWait();
      this.#pacing.reset();

      if (!continuous) this.#quality.interrupt();
    }

    // A comparison scene rendered ahead waits for its frame while playback runs on, until a cut,
    // a new 3D span or a revision replaces the view it was drawn for.
    const passed = moved && (around ? !around.keep : !continuous || held < at);

    if (passed || (next && this.role === "comparison" && held !== at)) this.#panels = undefined;

    if (next || moved) this.#failure = undefined;

    if (!view.scene3d && this.#scenes) this.#releaseScenes();
    this.#view = view;
    this.#frame = frame;
    this.#at = at;
    this.#playing = playing;

    if (view.gpu) {
      this.#gpu ??= new CompositionGpuSurface(
        this.canvas,
        this.#deviceChanged,
        this.budget,
        this.role,
      );
    } else if (this.#gpu) {
      this.#quality.reset();
      this.#gpu.dispose();
      this.#gpu = undefined;
    }
  }

  #deviceChanged = () => {
    if (!this.#gpu?.device) {
      this.#quality.reset();
      this.#cancelWait();
      this.#releaseScenes();
    }

    if (this.#view?.gpu) this.repaint();
  };

  #cancelWait() {
    this.#waiting?.abort();
    this.#waiting = undefined;
    this.#retrying = false;
  }

  #defer(pressure: PreviewPressure) {
    if (this.#waiting) return;
    this.#panels = undefined;
    const waiter = new AbortController();
    this.#waiting = waiter;

    const resume = () => {
      if (this.#waiting !== waiter) return;
      this.#waiting = undefined;
      this.#retrying = true;
      this.repaint();
    };

    pressure.onAvailable(waiter.signal, () => {
      if (this.#waiting !== waiter) return;

      if (!this.#retrying) return resume();
      // An immediately available resource can be reclaimed again before our retry.
      const id = requestAnimationFrame(resume);
      waiter.signal.addEventListener("abort", () => cancelAnimationFrame(id), { once: true });
    });
  }

  #releaseScenes() {
    this.#pending?.abort();
    this.#pending = undefined;
    this.#panels = undefined;
    const scenes = this.#scenes;
    this.#scenes = undefined;

    if (!scenes) return;
    this.#retiring = true;
    void scenes
      .dispose()
      .catch(() => {})
      .then(() => {
        this.#retiring = false;

        if (this.#view?.scene3d && !this.#waiting) this.repaint();
      });
  }

  // A comparison render aims at the frame playback will show when it finishes.
  #sceneTarget(view: PaintWindow, at: number, preparing: boolean) {
    if (this.role !== "comparison" || !this.#playing || preparing) return { target: at, ahead: 0 };
    const { from } = view.shot;

    return this.#pacing.target(at, from + view.from, from + view.until - 1);
  }

  async #renderScenes(
    doc: LiveFilm,
    view: PaintWindow,
    device: GPUDevice,
    target: number,
    ahead: number,
    scale: number,
    snapshot: PlaybackPicture | undefined,
    preparing = false,
  ) {
    const frame = target - view.shot.from;
    const ticks = this.#pacing.ticks;
    const control = new AbortController();
    const release = () => snapshot?.video?.close();

    if (snapshot?.video) control.signal.addEventListener("abort", release, { once: true });
    this.#pending = control;
    this.#scenes ??= new CompositionScenes(this.role);

    try {
      const start = performance.now();

      const textures = await this.#scenes.render(
        device,
        view.shot.scene,
        frame,
        doc.film.fps,
        (src) => sourceUrl(doc, src),
        control.signal,
        scale,
      );

      if (control.signal.aborted) return;

      this.#sceneMs = performance.now() - start;
      const comparison = this.role === "comparison" && this.#playing;

      if (
        this.#at === target ||
        (comparison && this.#pacing.finished(target, ahead, ticks, this.#sceneMs, preparing))
      )
        this.#panels = { doc, view, at: target, scale, textures };
      // Playback may have advanced during a draw. Present that complete picture, not
      // its textures on a newer video frame, and never acknowledge it as the new target.
      else if (snapshot) this.#submit(doc, { ...snapshot, textures }, false);
    } catch (error) {
      if (control.signal.aborted) return;

      if (error instanceof PreviewPressure) this.#defer(error);
      // A comparison render aims ahead of playback, but its error is the scene's, not that frame's.
      else if (this.#at === target || (this.role === "comparison" && this.#playing))
        this.#failure = "scene3dError";
    } finally {
      control.signal.removeEventListener("abort", release);

      if (!control.signal.aborted) release();

      if (this.#pending === control) {
        this.#pending = undefined;

        if (!this.#waiting) this.repaint();
      }
    }
  }

  #submit(doc: LiveFilm, input: CompositionPaintInput, current: boolean) {
    const gpu = this.#gpu;

    if (!gpu || this.failed) return false;
    const start = performance.now();
    const rendered = gpu.render(input);

    if (!rendered) {
      if (gpu.pressure) this.#defer(gpu.pressure);
      else if (current) this.#failure = "gpuError";
    } else {
      this.#retrying = false;
      const { num, den } = doc.film.fps;
      this.#quality.submitted(this.#sceneMs + performance.now() - start, (den * 1000) / num);
    }

    this.#sceneMs = 0;

    return rendered;
  }

  render(doc: LiveFilm, input: CompositionPaintInput, rememberVideo: () => void): boolean {
    const view = this.#view;

    if (!view || this.failed || this.#waiting) return false;

    // A video scene is never composited without its picture; the painter only prepares 3D.
    const preparing = !!input.scene.video && !input.video && !input.cached && !input.scrub;

    if (!view.gpu) return !preparing && this.#draw2d(input, rememberVideo);

    if (this.role === "comparison") this.#pacing.watch(this.loop(), doc.film.fps);
    const device = this.#gpu?.device;

    if (!device || !this.#gpu) return false;

    const quality = this.#quality.scale(input.pixelWidth, input.pixelHeight, this.#playing);

    if (!preparing && !this.#quality.admit(device.queue, this.repaint)) return false;

    const sized =
      quality === 1
        ? input
        : {
            ...input,
            pixelWidth: Math.round(input.pixelWidth * quality),
            pixelHeight: Math.round(input.pixelHeight * quality),
          };

    const scale = Math.min(1, sized.pixelWidth / input.width);
    const at = view.shot.from + input.frame;
    const panels = this.#panels;

    // A scene held for a later frame is checked when that frame comes.
    if (
      panels?.at === at &&
      (panels.scale !== scale ||
        (panels.view !== view &&
          !Equal.equals(
            panelsAt(panels.doc, panels.view, input.frame),
            panelsAt(doc, view, input.frame),
          )))
    )
      this.#panels = undefined;

    const held = this.#playing && this.#panels !== undefined && this.#panels.at !== at;

    if (view.scene3d && this.#panels?.at !== at) {
      if (held || this.#pending || this.#retiring) return false;
      const { target, ahead } = this.#sceneTarget(view, at, preparing);
      void this.#renderScenes(
        doc,
        view,
        device,
        target,
        ahead,
        scale,
        this.#playing && this.role !== "comparison" && !preparing
          ? playbackPicture(sized)
          : undefined,
        preparing,
      );

      return false;
    }

    if (preparing) return false;

    const rendered = this.#submit(
      doc,
      this.#panels ? { ...sized, textures: this.#panels.textures } : sized,
      true,
    );

    if (rendered && this.#panels) this.#pacing.presented();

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
    this.#quality.reset();
    this.#cancelWait();
    this.#releaseScenes();
    this.#gpu?.retry();
    this.#failure = undefined;
  }

  idle() {
    clearTimeout(this.#idle);
    this.#idle = setTimeout(() => this.suspend(), 750);
  }

  suspend() {
    clearTimeout(this.#idle);
    this.#quality.reset();
    this.#cancelWait();
    this.#view = undefined;
    this.#failure = undefined;
    this.#releaseScenes();
    this.#gpu?.dispose();
    this.#gpu = undefined;
    this.#surface.dispose();
  }

  dispose() {
    this.suspend();
  }
}
