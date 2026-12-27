import { Equal, Option } from "effect";

import {
  frameAt,
  pictureAt,
  secondsAt,
  sourceAt,
  type Shot,
} from "../../../src/core/composition.ts";
import { playbackUrl } from "../api/client.ts";
import { ComparisonPlayback } from "./comparison-playback.ts";
import { Clip, sourceUrl, type LiveFilm } from "./composition-clip.ts";
import type { CompositionPaintInput } from "./composition-gpu.ts";
import type { EditorPreviews } from "./editor-previews.ts";
import { FrameSeeker } from "./frame-seeker.ts";
import type { PaintKind } from "./paint-timing.ts";
import { ExactPlayback } from "./playback-exact.ts";
import { NativePlayback } from "./playback-native.ts";
import type { PaintWindow } from "./playback-window.ts";
import { seekVideo, type Player } from "./player.ts";
import { PreviewFrames } from "./preview-frames.ts";
import type { PreviewRole } from "./preview-priority.ts";
import { ScrubFrames } from "./scrub-preview.ts";
import { comparisonSource, startingComparison } from "./side-by-side.ts";
import { holdFrame } from "./video-frame-hold.ts";

interface Picture {
  kind: PaintKind;
  source: Pick<CompositionPaintInput, "cached" | "scrub" | "video">;
  cacheKey?: string;
}

interface Target {
  doc: LiveFilm;
  view: PaintWindow;
  frame: number;
  direction: number;
  width: number;
  height: number;
}

function sameTimeline(before: LiveFilm, doc: LiveFilm) {
  const film = before.film;
  const next = doc.film;

  return (
    film.output === next.output &&
    film.width === next.width &&
    film.height === next.height &&
    film.scenes.length === next.scenes.length &&
    film.scenes.every((scene, i) => {
      const other = next.scenes[i];

      return (
        scene.id === other?.id &&
        scene.frames === other.frames &&
        Equal.equals(scene.clip, other.clip)
      );
    })
  );
}

function nativePicture(element: HTMLVideoElement, target: number, paused: boolean) {
  if (typeof VideoFrame === "undefined") return;

  try {
    const frame = new VideoFrame(element);
    const { timestamp, duration } = frame;
    const delta = Math.round(target * 1_000_000) - timestamp;

    if (Math.abs(delta) <= 1 || (paused && duration !== null && delta > 0 && delta < duration - 1))
      return frame;
    frame.close();
  } catch {
    return;
  }
}

interface Packet {
  url: string;
  time: number;
  frame: VideoFrame;
}

/** No picture yet: the painter may prepare this frame's 3D scenes but presents nothing. */
const warm: Picture = { kind: "unverified", source: {} };

export class PreviewMedia {
  readonly #still: PreviewFrames;
  readonly #seeker: FrameSeeker | undefined;
  readonly #scrub: ScrubFrames | undefined;
  readonly #native = new NativePlayback();
  readonly #linked = new ComparisonPlayback();
  #managed: Clip | undefined;
  #video: Clip;
  #audio: Clip;
  #sound: Clip;
  #music: Clip;
  #standbyVideo: Clip;
  #standbyAudio: Clip;
  #standbySound: Clip;
  #prepared: Shot | undefined;
  readonly #exact: ExactPlayback | undefined;
  #last: Packet | undefined;
  #held: Packet | undefined;
  #release: ReturnType<typeof setTimeout> | undefined;
  #capture: VideoFrame | undefined;
  failed = false;

  constructor(
    private readonly player: Player,
    private readonly role: PreviewRole,
    budget: number,
    private readonly previews: EditorPreviews | undefined,
    ready: () => void,
    invalidate: () => void,
  ) {
    this.#video = new Clip(ready);
    this.#audio = new Clip(invalidate);
    this.#sound = new Clip(invalidate);
    this.#music = new Clip(invalidate);
    this.#standbyVideo = new Clip(ready);
    this.#standbyAudio = new Clip(invalidate);
    this.#standbySound = new Clip(invalidate);
    this.#still = previews?.footage ?? new PreviewFrames(Math.floor(budget / 4));

    if (role === "playhead") {
      this.#scrub = new ScrubFrames(invalidate, player.stripFrame, previews?.sheets);
      this.#seeker = new FrameSeeker(ready);
      this.#exact = new ExactPlayback();
    }
  }

  clock(doc: LiveFilm) {
    return this.#music.clock(doc);
  }

  hold(previous: number, time: number) {
    return this.#native.hold(previous, time);
  }

  #releasePictures() {
    clearTimeout(this.#release);
    this.#last = undefined;
    this.#held?.frame.close();
    this.#held = undefined;
    this.#capture?.close();
    this.#capture = undefined;
  }

  update(before: LiveFilm | undefined, doc: LiveFilm) {
    if (!before) return false;

    const changed =
      before.id !== doc.id ||
      before.dir !== doc.dir ||
      before.owner !== doc.owner ||
      !Equal.equals(before.film.fps, doc.film.fps) ||
      before.film.scenes.some(
        ({ video }) => video && before.assets[video.src] !== doc.assets[video.src],
      );

    if (changed) {
      this.#linked.leave();
      this.#releasePictures();
      this.#exact?.reset();
      this.#native.clear();
      this.#seeker?.dispose();
      this.#scrub?.release();
    }

    return !changed && sameTimeline(before, doc);
  }

  prefetch(doc: LiveFilm, shot: Shot, frame: number) {
    const video = shot.scene.video;

    if (video && this.#video.url === playbackUrl(sourceUrl(doc, video.src)))
      this.#seeker?.prefetch(secondsAt(doc.film.fps, pictureAt(video, frame)));
  }

  #prepare(doc: LiveFilm, shot: Shot, ahead: Shot | undefined, direction: number) {
    const { fps } = doc.film;
    const { loop } = this.player;

    const position =
      ahead && direction < 0
        ? secondsAt(fps, ahead.scene.frames - 1)
        : ahead && loop && ahead.from < shot.from
          ? Math.max(0, loop.start - secondsAt(fps, ahead.from))
          : 0;

    if (ahead !== this.#prepared) {
      this.#prepared = ahead;
      this.#standbyVideo.sync(doc, ahead?.scene.video, position, true, true);
      this.#standbyAudio.sync(doc, ahead?.scene.audio, position, true, true);
      this.#standbySound.sync(doc, ahead?.scene.clipAudio, position, true, true);
    }

    return frameAt(fps, position);
  }

  sync({ doc, view, frame, direction, width, height }: Target): Picture | undefined {
    const { shot, next } = view;
    const { scene } = shot;
    const { fps, music } = doc.film;
    const { time, muted, paused } = this.player.getState();
    const dragging = this.player.scrubbing;
    const playing = !paused && !dragging;
    const local = playing ? Math.max(0, time - secondsAt(fps, shot.from)) : secondsAt(fps, frame);
    const sourceFrame = pictureAt(scene.video, frame);
    const sourceTime = secondsAt(fps, sourceFrame);
    const url = scene.video && playbackUrl(sourceUrl(doc, scene.video.src));
    const comparison = this.role === "comparison";
    const target = comparison && playing && url && { url, clock: time, time: sourceTime };

    if (comparison) {
      comparisonSource(this.player, scene.video);

      if (!target) this.#linked.leave();
    }

    if (shot === this.#prepared) {
      [this.#video, this.#standbyVideo] = [this.#standbyVideo, this.#video];
      [this.#audio, this.#standbyAudio] = [this.#standbyAudio, this.#audio];
      [this.#sound, this.#standbySound] = [this.#standbySound, this.#sound];
      this.#prepared = undefined;
      this.#standbyVideo.release();
      this.#standbyAudio.release();
      this.#standbySound.release();
    }

    const key =
      !playing && url && !view.gpu
        ? `${url}:${fps.num}/${fps.den}:${sourceFrame}:${width}x${height}`
        : undefined;

    const cached = key ? this.#still.get(key) : undefined;
    const last = this.#last;
    this.#capture?.close();
    this.#capture = undefined;
    this.#last = undefined;

    if (this.#held && (playing || this.#held.url !== url || this.#held.time !== sourceTime))
      this.#releasePictures();

    // idle() closes the entire ring. Keep just the requested picture across a play → edit.
    if (!playing && last && last.url === url && last.time === sourceTime && last.frame.codedWidth) {
      const held = holdFrame(last.frame);

      if (Option.isSome(held)) {
        this.#held = { ...last, frame: held.value };
        this.#release = setTimeout(() => this.#releasePictures(), 1000);
      }
    }

    if (!playing) this.#exact?.idle();

    if (!playing && url) this.#seeker?.warm(url);
    else {
      this.#scrub?.release();
      this.#seeker?.dispose();
    }

    const still =
      this.#held?.frame ??
      (!playing && url && !cached && (!dragging || this.#seeker?.matches(sourceTime))
        ? this.#seeker?.seek(sourceTime)
        : undefined);

    if (!still) this.#seeker?.cancel();

    if (still === "pending") this.#scrub?.release();
    const exact = still === "pending" ? undefined : still;

    const quick =
      !playing && scene.video && !cached && !exact
        ? this.#scrub?.get(
            doc,
            scene.video.src,
            sourceTime,
            secondsAt(fps, sourceAt(scene.video, scene.frames)),
            dragging ? direction : 0,
          )
        : undefined;

    const pace = dragging ? (quick || this.#seeker?.available ? "thumbnail" : "scrub") : "track";
    const mode = still === "pending" ? "pending" : exact || (cached && !dragging) ? "still" : pace;

    const group = target
      ? this.#linked.sync(this.player, doc, shot, frame, target, local, this.#video)
      : undefined;

    if (this.#managed === this.#video && !group?.managed && playing && this.#video.url === url) {
      const speed = scene.video?.speed ?? 1;
      this.#video.element.playbackRate = speed;
      seekVideo(this.#video.element, local * speed + secondsAt(fps, sourceAt(scene.video, 0)));
    }

    this.#managed = group?.managed ? this.#video : undefined;

    const picture =
      !group?.managed &&
      this.#video.sync(doc, scene.video, local, !playing, muted || !!scene.clipAudio, mode);

    const sound = !dragging && (this.role === "playhead" || comparison);

    if (sound) {
      const embedded = group?.feed && !muted && scene.video?.volume !== 0 ? scene.video : undefined;
      this.#audio.sync(doc, scene.audio, local, paused, muted);
      this.#sound.sync(doc, scene.clipAudio ?? embedded, local, paused, muted);
      this.#music.sync(doc, music, time, paused, muted, "clock");
    } else if (comparison && this.#sound.url) this.#sound.release();

    const ahead = (playing || dragging) && next !== shot ? next : undefined;
    const position = this.#prepare(doc, shot, ahead, direction);
    const decoder = playing ? this.#exact : undefined;
    const active = scene.video && decoder?.shot(doc, shot, frame, fps, 0);
    const standby = ahead && decoder?.shot(doc, ahead, position, fps, 1);
    const decoded = decoder?.sync(active, standby).frame;

    if (decoded && url) this.#last = { url, time: sourceTime, frame: decoded };

    this.#native.bind(
      playing && picture && !active && !group?.frame && !group?.hold ? shot : undefined,
      this.#video.element,
      fps,
    );
    this.failed =
      (sound && (this.#audio.failed || this.#sound.failed || this.#music.failed)) ||
      (this.#video.failed && !cached && !still && !active && !group?.frame);

    if (!scene.video) return { kind: "exact", source: {} };

    if (cached) return { kind: "cached", source: { cached } };
    const video = exact ?? decoded ?? group?.frame;

    if (video) return { kind: "exact", source: { video }, ...(key && { cacheKey: key }) };

    if (group?.captured) return { kind: "native", source: { video: group.captured } };

    if (group?.hold) return view.gpu && view.scene3d ? warm : undefined;

    if (active && view.gpu) return;

    const fallback = still === "pending" && url && this.#video.positioned(url, sourceTime);

    if (!picture && !fallback)
      return quick ? { kind: "thumbnail", source: { scrub: quick } } : undefined;
    const element = this.#video.element;

    if (!element.videoWidth || !element.videoHeight) return;

    if (dragging) return { kind: "thumbnail", source: { video: element } };
    const captured = playing && this.#native.at(sourceTime);

    if (captured) return { kind: "native", source: { video: captured } };
    const verified = nativePicture(element, sourceTime, paused);

    if (verified) {
      if (paused) verified.close();
      else this.#capture = verified;

      return {
        kind: "native",
        source: { video: paused ? element : verified },
        ...(key && { cacheKey: key }),
      };
    }

    if (fallback || (comparison && paused && startingComparison(this.player))) return;

    return { kind: "unverified", source: { video: element } };
  }

  remember(key: string, canvas: HTMLCanvasElement) {
    this.#still.remember(key, canvas);
  }

  warm(doc: LiveFilm, shot: Shot, frame: number) {
    const { scene } = shot;
    const { fps } = doc.film;

    if (this.role !== "playhead" || !scene.video) return;

    this.#exact?.prime(doc, shot, frame, fps);

    this.#scrub?.warm(
      doc,
      scene.video.src,
      secondsAt(fps, pictureAt(scene.video, frame)),
      secondsAt(fps, sourceAt(scene.video, scene.frames)),
    );
  }

  retry() {
    for (const clip of [this.#video, this.#audio, this.#sound, this.#music])
      if (clip.failed) clip.release();
    this.#releasePictures();
    this.#linked.retry();
    this.#exact?.retry();
  }

  suspend() {
    this.#linked.leave();
    this.#releasePictures();
    this.#prepared = undefined;
    this.#native.clear();
    this.#exact?.idle();

    for (const clip of [
      this.#video,
      this.#audio,
      this.#sound,
      this.#music,
      this.#standbyVideo,
      this.#standbyAudio,
      this.#standbySound,
    ])
      if (clip.url) clip.release();
  }

  dispose() {
    this.suspend();

    if (!this.previews) this.#still.dispose();

    for (const target of [this.#scrub, this.#seeker, this.#exact]) target?.dispose();
  }
}
