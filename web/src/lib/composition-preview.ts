import { fadeAt, frameAt, secondsAt, totalFrames } from "../../../src/core/composition.ts";
import type { LiveFilm } from "./composition-clip.ts";
import { CompositionImages, loadBitmap, PREVIEW_BYTES } from "./composition-images.ts";
import { plan, type PreparedShot } from "./composition-paint.ts";
import { posterKey } from "./composition-poster.ts";
import { PreviewMedia } from "./composition-preview-media.ts";
import { CompositionPreviewPaint, type PreviewFailure } from "./composition-preview-paint.ts";
import type { EditorPreviews } from "./editor-previews.ts";
import { clearFramePainted, noteFramePainted } from "./frame-paint.ts";
import { confirmsFrame, notePainted, notePlan, timingEnabled } from "./paint-timing.ts";
import { planPaintWindow, type PaintWindow } from "./playback-window.ts";
import type { Player } from "./player.ts";
import {
  onPreviewBusy,
  onPreviewIdle,
  previewBusy,
  setPreviewDemand,
  type PreviewRole,
} from "./preview-priority.ts";

export type { LiveFilm } from "./composition-clip.ts";

export type { PreviewFailure };

export class CompositionPreview {
  #doc: LiveFilm | undefined;
  #shots: PreparedShot[] = [];
  #frame = -1;
  #poster = -1;
  #prepare: ReturnType<typeof setTimeout> | undefined;
  #width = 1;
  #rasterScale = 1;
  readonly #role: PreviewRole;
  readonly #media: PreviewMedia;
  readonly #priorities: (() => void)[] = [];
  #yielded = false;
  #painter: CompositionPreviewPaint;
  #tick: number | undefined;
  #window: PaintWindow | undefined;
  #lastIndex = 0;
  #direction = 1;
  #scheduled = 0;
  #observer: ResizeObserver;
  #detach: () => void;
  #unsubscribe: () => void;
  #invalidate = () => {
    if (!this.#doc || this.#scheduled) return;
    this.#scheduled = requestAnimationFrame(() => {
      this.#scheduled = 0;
      this.#paint();
    });
  };
  #bitmapReady = () => {
    this.#painter.sourceReady();

    if (!this.player.getState().paused) return this.#invalidate();
    this.#paint();
  };
  #images: CompositionImages<ImageBitmap>;
  #getBitmap = (key: string) => this.#images.get(key);
  #pausedAt = -1;
  #warning: PreviewFailure | undefined;

  #demand(active: boolean) {
    if (this.#role === "playhead") setPreviewDemand(this, active);
  }

  #yield = () => {
    if (this.#yielded || !this.#doc) return;
    this.#yielded = true;
    this.#media.suspend();
    this.#painter.suspend();
    this.#window = undefined;
    this.#images.plan([], new Set());
  };

  #warn(reason: PreviewFailure | undefined) {
    if (this.#warning === reason) return;
    this.#warning = reason;
    this.warn(reason !== undefined, reason);
  }

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly player: Player,
    private readonly warn: (failed: boolean, reason?: PreviewFailure) => void,
    private readonly budget = PREVIEW_BYTES,
    private readonly previews?: EditorPreviews,
    private readonly onPoster?: () => void,
    role?: PreviewRole,
  ) {
    this.#role = onPoster
      ? "poster"
      : (role ?? (budget < PREVIEW_BYTES ? "comparison" : "playhead"));
    this.#media = new PreviewMedia(
      player,
      this.#role,
      budget,
      previews,
      this.#bitmapReady,
      this.#invalidate,
    );
    this.#images = new CompositionImages(
      loadBitmap,
      this.#bitmapReady,
      previews?.layers ?? Math.ceil(budget * 0.75),
    );
    this.#painter = new CompositionPreviewPaint(
      canvas,
      Math.ceil(budget * 0.75),
      this.#paint,
      this.#role,
      () => player.loop,
    );

    if (this.#role !== "playhead") {
      this.#priorities.push(
        onPreviewBusy(this.#yield),
        onPreviewIdle(() => {
          if (this.#yielded) this.#invalidate();
        }),
      );
    }

    this.#width = canvas.clientWidth;
    this.#detach = player.attachComposition(
      () => (this.#doc ? this.#media.clock(this.#doc) : undefined),
      (time) => this.#prefetch(time),
      (previous, time) => {
        if (!this.#media.hold(previous, time)) {
          this.#tick = time;

          return false;
        }

        // A comparison clock advances while its native picture holds, so that is still a tick.
        // Clear it unless this refresh paints, so a later seek to the same time is no tick.
        if (this.#role === "comparison") {
          this.#tick = time;
          queueMicrotask(() => {
            if (this.#tick === time) this.#tick = undefined;
          });
        }
        // The held refresh brought the unconfirmed frame's late picture: show it in place.
        else if (this.#role === "playhead" && this.#frame === -1) this.#paint();

        return true;
      },
    );
    this.#unsubscribe = player.subscribe(this.#paint);
    this.#observer = new ResizeObserver(() => {
      this.#width = canvas.clientWidth;

      if (!this.#doc) return;
      this.#resize(this.#doc);

      const width = Math.min(
        this.#doc.film.width,
        Math.max(1, Math.round(this.#width * devicePixelRatio)),
      );

      if (this.canvas.width === width || !player.getState().paused) return;
      this.#frame = -1;
      this.#demand(true);
      this.#invalidate();
    });
    this.#observer.observe(canvas);
  }

  #resize(doc: LiveFilm, force = false) {
    const ratio = (this.#width * devicePixelRatio) / doc.film.width;
    const scale = Math.min(1, Math.max(0.25, Math.ceil(ratio * 4) / 4));

    if (!force && scale === this.#rasterScale) return;
    const same = scale === this.#rasterScale && this.#doc?.film.width === doc.film.width;
    const previous = same ? this.#shots : undefined;
    const prior = previous ? new Set(previous.map((shot) => shot.layers)) : undefined;
    const start = timingEnabled ? performance.now() : 0;
    this.#rasterScale = scale;
    this.#shots = plan(doc, scale, Math.ceil(this.budget * 0.75), previous);

    if (timingEnabled && this.#role === "playhead") {
      const kept = prior ? this.#shots.filter((s) => prior.has(s.layers)).length : 0;
      notePlan(start, kept, this.#shots.length);
    }

    this.#window = undefined;
  }

  update(doc: LiveFilm) {
    if (
      this.#doc?.film === doc.film &&
      this.#doc.id === doc.id &&
      this.#doc.owner === doc.owner &&
      this.#doc.revision === doc.revision &&
      this.#doc.dir === doc.dir &&
      this.#doc.assets === doc.assets
    )
      return;
    this.#demand(true);
    const before = this.#doc?.film;
    const sameTimeline = this.#media.update(this.#doc, doc);
    const attaching = this.#doc === undefined || this.#poster >= 0;
    clearTimeout(this.#prepare);
    clearFramePainted(this.player, this.canvas);
    this.#poster = -1;
    this.#resize(doc, true);
    this.#frame = -1;
    this.#pausedAt = -1;
    this.#doc = doc;
    const { width, height, fps } = doc.film;

    if (attaching && this.previews && this.player.getState().paused) {
      const frame = Math.min(frameAt(fps, this.player.getState().time), totalFrames(doc.film) - 1);
      const still = this.previews.posters.get(posterKey(doc, this.#shots, frame));

      if (still && this.#painter.poster(still)) {
        if (this.#role === "playhead") notePainted("poster");
        this.#poster = frame;
        this.#prepare = setTimeout(() => {
          this.#poster = -1;
          this.#invalidate();
        }, 340);
      }
    }

    const state = this.player.getState();

    if (!sameTimeline || state.paused || this.player.position !== state.time)
      this.player.updateComposition(
        secondsAt(fps, totalFrames(doc.film)),
        width / height,
        secondsAt(fps, 1),
        before ? { before, after: doc.film } : undefined,
      );
    this.#paint();
  }

  #prefetch(time: number) {
    const doc = this.#doc;

    if (!doc || this.#role !== "playhead") return;
    const { fps } = doc.film;
    const index = frameAt(fps, time);
    const shot = this.#shots.find((s) => s.until > index);

    if (shot) this.#media.prefetch(doc, shot, index - shot.from);
  }

  #paint = () => {
    const doc = this.#doc;

    if (!doc) return;
    const { width, height, fps } = doc.film;
    const { paused, time } = this.player.getState();
    const playing = !paused && !this.player.scrubbing;
    const advancing = this.#tick === time;
    this.#tick = undefined;

    const index = Math.min(frameAt(fps, time), (this.#shots.at(-1)?.until ?? 1) - 1);
    const active = !paused || this.player.scrubbing;
    const settled = index === this.#pausedAt && index === this.#frame;
    this.#demand(active || !settled);

    if (!settled || active) {
      if (this.#frame !== index || !playing) {
        this.#frame = -1;
        clearFramePainted(this.player, this.canvas);
      }

      this.#pausedAt = -1;
    }

    if (this.#role !== "playhead" && previewBusy()) return this.#yield();
    this.#yielded = false;
    const holding = this.#poster >= 0 && this.#poster === index && paused && !this.player.scrubbing;

    if (this.#poster >= 0 && !holding) {
      this.#poster = -1;
      clearTimeout(this.#prepare);
      this.#frame = -1;
    }

    const at = this.#shots.findIndex((s) => s.until > index);
    const shot = this.#shots[at];

    if (!shot) return this.#demand(false);
    const { scene } = shot;
    const frame = index - shot.from;
    const dragging = this.player.scrubbing;

    if (!dragging) this.#direction = 1;
    else if (index !== this.#lastIndex) this.#direction = Math.sign(index - this.#lastIndex);
    this.#lastIndex = index;
    const loop = this.player.loop;

    const single = this.#role === "poster" || this.#role === "strip";

    const next = single
      ? undefined
      : !dragging &&
          loop &&
          frameAt(fps, loop.end) <= shot.until &&
          loop.start <= time &&
          time < loop.end
        ? this.#shots.find((s) => s.until > frameAt(fps, loop.start))
        : this.#shots[at + this.#direction];

    let view = this.#window;

    if (
      !view ||
      view.shot !== shot ||
      view.next !== next ||
      frame < view.from ||
      frame >= view.until
    ) {
      const planned = planPaintWindow(shot, next, frame, single);
      this.#images.plan(planned.requests, planned.visible);
      this.#window = planned.window;
      view = planned.window;
    }

    const scale = Math.min(1, (Math.max(1, this.#width) * devicePixelRatio) / width);
    const w = Math.round(width * scale);
    const h = Math.max(1, Math.round(height * scale));

    const picture = this.#media.sync({
      doc,
      view,
      frame,
      direction: this.#direction,
      width: w,
      height: h,
    });

    if (this.#frame !== index || (active && settled))
      this.#painter.select(view, frame, playing, advancing);

    const missing = this.#media.failed || view.keys.some((key) => this.#images.failed(key));

    this.#warn(this.#painter.failure ?? (missing ? "assetError" : undefined));

    if (this.#warning && !active) this.#demand(false);

    if (this.#frame === index || this.#painter.failed || !picture) return;

    if (view.keys.some((key) => !this.#images.get(key))) return;

    if (holding) {
      if (!confirmsFrame(picture.kind)) return;
      this.#poster = -1;
      clearTimeout(this.#prepare);
    }

    const rendered = this.#painter.render(
      doc,
      {
        width,
        height,
        pixelWidth: w,
        pixelHeight: h,
        scene,
        frame,
        layers: view.layers,
        getBitmap: this.#getBitmap,
        fade: fadeAt(scene, frame),
        ...picture.source,
      },
      () => {
        if (picture.cacheKey) this.#media.remember(picture.cacheKey, this.canvas);
      },
    );

    if (!rendered) {
      if (this.#painter.failed) {
        this.#warn(this.#painter.failure);

        if (!active) this.#demand(false);
      }

      return;
    }

    if (this.#role === "playhead") notePainted(picture.kind);

    if (!active && picture.kind !== "thumbnail") {
      this.#painter.idle();
      this.#demand(false);

      if (confirmsFrame(picture.kind)) this.#media.warm(doc, shot, frame);
    }

    if (confirmsFrame(picture.kind)) {
      this.#frame = index;
      this.#pausedAt = active ? -1 : index;
      noteFramePainted(this.player, this.canvas, index, fps);
    }

    if (picture.kind !== "thumbnail") this.onPoster?.();
  };

  retry() {
    this.#demand(true);
    this.#frame = -1;
    this.#images.retry();
    this.#painter.retry();
    this.#media.retry();
    this.#invalidate();
  }

  dispose() {
    if (
      this.previews &&
      this.#doc &&
      this.#pausedAt >= 0 &&
      this.#pausedAt === this.#frame &&
      !this.#warning &&
      !this.player.scrubbing
    )
      this.previews.posters.remember(posterKey(this.#doc, this.#shots, this.#frame), this.canvas);
    this.#doc = undefined;
    this.#demand(false);

    for (const unsubscribe of this.#priorities) unsubscribe();
    clearFramePainted(this.player, this.canvas);
    this.#observer.disconnect();
    clearTimeout(this.#prepare);
    cancelAnimationFrame(this.#scheduled);
    this.#unsubscribe();
    this.#detach();
    this.#images.dispose();

    this.#media.dispose();
    this.#painter.dispose();
  }
}
