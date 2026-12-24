import {
  fadeAt,
  frameAt,
  pictureAt,
  sourceAt,
  secondsAt,
  totalFrames,
  type Shot,
} from "../../../src/core/composition.ts";
import { playbackUrl } from "../api/client.ts";
import { Clip, sourceUrl, type LiveFilm } from "./composition-clip.ts";
import { CompositionImages, loadBitmap, PREVIEW_BYTES } from "./composition-images.ts";
import { plan, type PreparedShot } from "./composition-paint.ts";
import { posterKey } from "./composition-poster.ts";
import { CompositionPreviewPaint, type PreviewFailure } from "./composition-preview-paint.ts";
import type { EditorPreviews } from "./editor-previews.ts";
import { clearFramePainted, noteFramePainted } from "./frame-paint.ts";
import { FrameSeeker } from "./frame-seeker.ts";
import { notePainted, notePlan, timingEnabled } from "./paint-timing.ts";
import { ExactPlayback } from "./playback-exact.ts";
import type { ExactResult } from "./playback-frames.ts";
import { NativePlayback } from "./playback-native.ts";
import { planPaintWindow, type PaintWindow } from "./playback-window.ts";
import type { Player } from "./player.ts";
import { PreviewFrames } from "./preview-frames.ts";
import { ScrubFrames } from "./scrub-preview.ts";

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
  #still: PreviewFrames;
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
      this.#frame = -1;
      this.#pausedAt = -1;
      this.#paint();
    });
  };
  #bitmapReady = () => {
    this.#painter.sourceReady();

    if (!this.player.getState().paused) return this.#invalidate();
    this.#frame = -1;
    this.#paint();
  };
  #images: CompositionImages<ImageBitmap>;
  #getBitmap = (key: string) => this.#images.get(key);
  #scrub: ScrubFrames | undefined;
  #seeker: FrameSeeker | undefined;
  #exact: ExactPlayback | undefined;
  #exactDrawn = -1;
  #pausedAt = -1;
  #native = new NativePlayback();
  #video = new Clip(this.#bitmapReady);
  #audio = new Clip(this.#invalidate);
  #sound = new Clip(this.#invalidate);
  #music = new Clip(this.#invalidate);
  #clips = [this.#video, this.#audio, this.#sound, this.#music];
  #prepared: Shot | undefined;
  #standbyVideo = new Clip(this.#bitmapReady);
  #standbyAudio = new Clip(this.#invalidate);
  #standbySound = new Clip(this.#invalidate);
  #warning: PreviewFailure | undefined;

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
  ) {
    if (budget === PREVIEW_BYTES) {
      this.#scrub = new ScrubFrames(this.#invalidate, player.stripFrame, previews?.sheets);
      this.#seeker = new FrameSeeker(this.#bitmapReady);
      this.#exact = new ExactPlayback();
    }

    this.#still = previews?.footage ?? new PreviewFrames(Math.floor(budget / 4));
    this.#images = new CompositionImages(
      loadBitmap,
      this.#bitmapReady,
      previews?.layers ?? Math.ceil(budget * 0.75),
    );
    this.#painter = new CompositionPreviewPaint(canvas, Math.ceil(budget * 0.75), () => {
      this.#frame = -1;
      this.#paint();
    });
    this.#width = canvas.clientWidth;
    this.#detach = player.attachComposition(
      () => (this.#doc ? this.#music.clock(this.#doc) : undefined),
      (time) => this.#prefetch(time),
      (previous, time) => {
        if (this.#native.hold(previous, time)) return true;
        this.#tick = time;

        return false;
      },
    );
    this.#unsubscribe = player.subscribe(this.#paint);
    this.#observer = new ResizeObserver(() => {
      this.#width = canvas.clientWidth;

      if (this.#doc) this.#resize(this.#doc);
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

    if (timingEnabled && this.budget === PREVIEW_BYTES && !this.onPoster) {
      const kept = prior ? this.#shots.filter((s) => prior.has(s.layers)).length : 0;
      notePlan(start, kept, this.#shots.length);
    }

    this.#window = undefined;
  }

  update(doc: LiveFilm) {
    if (
      this.#doc?.film === doc.film &&
      this.#doc.revision === doc.revision &&
      this.#doc.dir === doc.dir &&
      this.#doc.assets === doc.assets
    )
      return;
    const before = this.#doc?.film;
    const attaching = this.#doc === undefined || this.#poster >= 0;
    clearTimeout(this.#prepare);
    clearFramePainted(this.player, this.canvas);
    this.#poster = -1;
    this.#resize(doc, true);
    this.#frame = -1;
    this.#exact?.reset();
    this.#exactDrawn = -1;
    this.#pausedAt = -1;
    this.#doc = doc;
    const { width, height, fps } = doc.film;

    if (attaching && this.previews && this.player.getState().paused) {
      const frame = Math.min(frameAt(fps, this.player.getState().time), totalFrames(doc.film) - 1);
      const still = this.previews.posters.get(posterKey(doc, this.#shots, frame));

      if (still && this.#painter.poster(still)) {
        noteFramePainted(this.player, this.canvas, frame, fps);

        if (this.budget === PREVIEW_BYTES && !this.onPoster) notePainted("poster");
        this.#poster = frame;
        this.#prepare = setTimeout(() => {
          this.#poster = -1;
          this.#invalidate();
        }, 340);
      }
    }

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

    if (!doc || !this.#seeker) return;
    const { fps } = doc.film;
    const index = frameAt(fps, time);
    const shot = this.#shots.find((s) => s.until > index);
    const video = shot?.scene.video;

    if (shot && video && this.#video.url === playbackUrl(sourceUrl(doc, video.src)))
      this.#seeker.prefetch(secondsAt(fps, pictureAt(video, index - shot.from)));
  }

  #paint = () => {
    const doc = this.#doc;

    if (!doc) return;
    const { width, height, fps, music } = doc.film;
    const { paused, time, muted } = this.player.getState();
    const playing = !paused && !this.player.scrubbing;
    const advancing = this.#tick === time;
    this.#tick = undefined;

    if (!playing) {
      this.#exact?.idle();
      this.#exactDrawn = -1;
    }

    const index = Math.min(frameAt(fps, time), (this.#shots.at(-1)?.until ?? 1) - 1);
    const holding = this.#poster >= 0 && this.#poster === index && paused && !this.player.scrubbing;

    if (this.#poster >= 0 && !holding) {
      this.#poster = -1;
      clearTimeout(this.#prepare);
      this.#frame = -1;
    }

    const at = this.#shots.findIndex((s) => s.until > index);
    const shot = this.#shots[at];

    if (!shot) return;
    const { scene } = shot;
    const frame = index - shot.from;
    const local = paused ? secondsAt(fps, frame) : Math.max(0, time - secondsAt(fps, shot.from));

    if (shot.scene === this.#prepared?.scene) {
      [this.#video, this.#standbyVideo] = [this.#standbyVideo, this.#video];
      [this.#audio, this.#standbyAudio] = [this.#standbyAudio, this.#audio];
      [this.#sound, this.#standbySound] = [this.#standbySound, this.#sound];
      this.#clips = [this.#video, this.#audio, this.#sound, this.#music];
      this.#standbySound.release();
      this.#prepared = undefined;
      this.#standbyAudio.release();
      this.#standbyVideo.release();
    }

    const dragging = paused && this.player.scrubbing;

    if (!dragging) this.#direction = 1;
    else if (index !== this.#lastIndex) this.#direction = Math.sign(index - this.#lastIndex);
    this.#lastIndex = index;
    const loop = this.player.loop;

    const next = this.onPoster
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
      const planned = planPaintWindow(shot, next, frame, this.onPoster !== undefined);
      this.#images.plan(planned.requests, planned.visible);
      this.#window = planned.window;
      view = planned.window;
    }

    this.#painter.select(view, frame, playing, advancing);

    if (!holding && (this.#frame !== index || (!playing && this.#pausedAt !== index))) {
      this.#frame = -1;
      clearFramePainted(this.player, this.canvas);
    }

    const scale = Math.min(1, (Math.max(1, this.#width) * devicePixelRatio) / width);
    const w = Math.round(width * scale);
    const h = Math.max(1, Math.round(height * scale));
    const sourceFrame = pictureAt(scene.video, frame);
    const sourceTime = secondsAt(fps, sourceFrame);
    const end = secondsAt(fps, sourceAt(scene.video, scene.frames));
    const url = paused && scene.video ? playbackUrl(sourceUrl(doc, scene.video.src)) : undefined;

    const videoKey =
      url && !view.gpu ? `${url}:${fps.num}/${fps.den}:${sourceFrame}:${w}x${h}` : undefined;

    const cached = videoKey ? this.#still.get(videoKey) : undefined;

    if (url) this.#seeker?.warm(url);
    else {
      this.#scrub?.release();
      this.#seeker?.dispose();
    }

    const still =
      url &&
      !cached &&
      (!dragging || this.#seeker?.matches(sourceTime)) &&
      (sourceTime === 0 || !this.#video.positioned(url, sourceTime))
        ? this.#seeker?.seek(sourceTime)
        : undefined;

    if (!still) this.#seeker?.cancel();

    if (still === "pending") this.#scrub?.release();
    const exact = still === "pending" ? undefined : still;

    const quick =
      paused && scene.video && !cached && !exact
        ? this.#scrub?.get(doc, scene.video.src, sourceTime, end, dragging ? this.#direction : 0)
        : undefined;

    const pace = dragging ? (quick || this.#seeker?.available ? "thumbnail" : "scrub") : "track";
    const mode = still === "pending" ? "pending" : exact || (cached && !dragging) ? "still" : pace;
    const quiet = muted || !!scene.clipAudio;
    const picture = this.#video.sync(doc, scene.video, local, paused, quiet, mode);
    const temporary = picture ? undefined : quick;

    if (!dragging && !this.onPoster) {
      this.#audio.sync(doc, scene.audio, local, paused, muted);
      this.#sound.sync(doc, scene.clipAudio, local, paused, muted);
      this.#music.sync(doc, music, time, paused, muted, "clock");
    }

    const exactShot =
      this.#exact && !this.onPoster && playing && scene.video
        ? this.#exact.shot(doc, shot, frame, fps, 0)
        : undefined;

    const exactRetry = playing && exactShot !== undefined && this.#exactDrawn !== index;
    const native = playing && picture && !exactShot ? shot : undefined;
    this.#native.bind(native, this.#video.element, fps);

    if (!holding && index === this.#frame && !exactRetry) return;

    const ahead = next === shot ? undefined : next;

    if (ahead?.scene !== this.#prepared?.scene || ahead?.from !== this.#prepared?.from) {
      const position =
        ahead && this.#direction < 0
          ? secondsAt(fps, ahead.scene.frames - 1)
          : ahead && loop && ahead.from < shot.from
            ? Math.max(0, loop.start - secondsAt(fps, ahead.from))
            : 0;

      this.#prepared = ahead;
      this.#standbyVideo.sync(doc, ahead?.scene.video, position, true, true);
      this.#standbyAudio.sync(doc, ahead?.scene.audio, position, true, true);
      this.#standbySound.sync(doc, ahead?.scene.clipAudio, position, true, true);
    }

    let exactResult: ExactResult | undefined;

    if (this.#exact && !this.onPoster && playing) {
      const nextLocal =
        ahead && loop && ahead.from < shot.from
          ? Math.max(0, frameAt(fps, loop.start) - ahead.from)
          : ahead && this.#direction < 0
            ? ahead.scene.frames - 1
            : 0;

      const nextShot = ahead ? this.#exact.shot(doc, ahead, nextLocal, fps, 1) : undefined;
      exactResult = this.#exact.sync(exactShot, nextShot);
    }

    const exactFrame = exactResult?.frame;

    const missing =
      this.#clips.some((clip) => clip.failed) || view.keys.some((key) => this.#images.failed(key));

    this.#warn(this.#painter.failure ?? (missing ? "assetError" : undefined));

    if (this.#painter.failed) return;

    if (exactShot && !exactFrame && (view.gpu || index === this.#pausedAt)) return;

    if (view.keys.some((key) => !this.#images.get(key))) return;

    if (holding) {
      if (temporary || !(picture || exact || cached)) return;
      this.#poster = -1;
      clearTimeout(this.#prepare);
    }

    if (!picture && !exact && !cached && !quick && !exactFrame) return;

    const video =
      !cached && !temporary && scene.video
        ? (exact ?? exactFrame ?? this.#native.at(sourceTime) ?? this.#video.element)
        : undefined;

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
        ...(cached && { cached }),
        ...(temporary && { scrub: temporary }),
        ...(video && { video }),
      },
      () => {
        if (videoKey && (!dragging || exact)) this.#still.remember(videoKey, this.canvas);
      },
    );

    if (!rendered) {
      if (this.#painter.failed) this.#warn(this.#painter.failure);

      return;
    }

    const exactReady = playing && exactShot !== undefined && exactFrame !== undefined;

    const approximate =
      !!temporary ||
      (dragging && !!scene.video && !cached && !exact) ||
      (view.gpu && playing && this.#native.missed(sourceTime)) ||
      (playing && !!exactShot && !exactReady);

    if (this.budget === PREVIEW_BYTES && !this.onPoster)
      notePainted(cached ? "cached" : approximate ? "thumbnail" : "exact");
    this.#frame = approximate ? -1 : index;
    this.#exactDrawn = exactReady ? index : -1;
    this.#pausedAt = playing || approximate ? -1 : index;

    if (!approximate) {
      noteFramePainted(this.player, this.canvas, index, fps);
      this.onPoster?.();
    }

    if (paused && !dragging && scene.video && !temporary)
      this.#scrub?.warm(doc, scene.video.src, sourceTime, end);
  };

  retry() {
    this.#images.retry();
    this.#painter.retry();

    for (const clip of this.#clips) if (clip.failed) clip.release();
    this.#exact?.retry();
    this.#invalidate();
  }

  dispose() {
    if (this.previews && this.#doc && this.#frame >= 0 && !this.#warning && !this.player.scrubbing)
      this.previews.posters.remember(posterKey(this.#doc, this.#shots, this.#frame), this.canvas);
    this.#doc = undefined;
    clearFramePainted(this.player, this.canvas);
    this.#observer.disconnect();
    clearTimeout(this.#prepare);
    cancelAnimationFrame(this.#scheduled);
    this.#unsubscribe();
    this.#detach();
    this.#images.dispose();

    if (!this.previews) this.#still.dispose();

    for (const target of [this.#scrub, this.#seeker, this.#exact]) target?.dispose();
    this.#native.clear();
    this.#painter.dispose();

    for (const clip of this.#clips) clip.release();

    for (const clip of [this.#standbySound, this.#standbyVideo, this.#standbyAudio]) clip.release();
  }
}
