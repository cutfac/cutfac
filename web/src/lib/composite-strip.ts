import { Option } from "effect";

import {
  pictureAt,
  secondsAt,
  timeline,
  totalFrames,
  type Composition,
  type Scene,
} from "../../../src/core/composition.ts";
import { FRAME_HEIGHT, PREVIEW_FRAMES } from "../../../src/core/videoPreviewSchema.ts";
import { playbackUrl } from "../api/client.ts";
import { sourceUrl, type LiveFilm } from "./composition-clip.ts";
import type { Frames } from "./filmstrip.ts";
import { createStripPainter } from "./strip-paint.ts";
import type { TimelineWindow } from "./timeline-window.ts";

export interface StripSize {
  readonly width: number;
  readonly height: number;
}

export interface StripSlot {
  readonly key: string;
  readonly shot: number;
  readonly frame: number;
  readonly video: Option.Option<{ readonly src: string; readonly time: number }>;
}

export function stripSize(film: Composition): StripSize {
  const scale = Math.min(FRAME_HEIGHT / film.height, 224 / film.width);

  return {
    width: Math.max(1, Math.round(film.width * scale)),
    height: Math.max(1, Math.round(film.height * scale)),
  };
}

function stamps(doc: LiveFilm, scene: Scene) {
  const paths = new Set<string>();

  if (scene.video) paths.add(scene.video.src);

  if (scene.audio) paths.add(scene.audio.src);

  if (scene.clipAudio) paths.add(scene.clipAudio.src);

  for (const layer of scene.layers) if (layer.kind === "image") paths.add(layer.src);

  return [...paths].map((path) => [path, doc.assets[path] ?? null]);
}

export function stripSlots(
  doc: LiveFilm,
  zoom: TimelineWindow | undefined,
  size: StripSize,
): readonly StripSlot[] {
  const shots = timeline(doc.film);
  const rate = doc.film.fps.num / doc.film.fps.den;
  const first = zoom ? zoom.start * rate : 0;
  const last = zoom ? zoom.end * rate : totalFrames(doc.film);
  const limit = Math.max(0, totalFrames(doc.film) - 1);
  let index = 0;

  return Array.from({ length: PREVIEW_FRAMES }, (_, slot) => {
    const sampled = Math.floor(first + ((slot + 0.5) / PREVIEW_FRAMES) * (last - first) + 1e-7);
    const frame = Math.max(0, Math.min(limit, sampled));

    while (index < shots.length && frame >= (shots[index]?.until ?? 0)) index++;

    const shot = shots[index];

    if (!shot) throw new Error("Timeline has no scene");

    const local = frame - shot.from;

    const video = shot.scene.video
      ? Option.some({
          src: playbackUrl(sourceUrl(doc, shot.scene.video.src)),
          time: secondsAt(doc.film.fps, pictureAt(shot.scene.video, local)),
        })
      : Option.none();

    const key = JSON.stringify([
      doc.dir,
      doc.film.width,
      doc.film.height,
      doc.film.fps.num,
      doc.film.fps.den,
      size.width,
      size.height,
      local,
      shot.scene,
      stamps(doc, shot.scene),
    ]);

    return { key, shot: index, frame: local, video };
  });
}

export interface PaintResult {
  readonly picture: string;
  readonly complete: boolean;
}

export type PaintSlot = (
  doc: LiveFilm,
  slot: StripSlot,
  size: StripSize,
  signal: AbortSignal,
) => Promise<PaintResult>;

export interface StripTarget {
  readonly doc: LiveFilm;
  readonly size: StripSize;
  readonly slots: readonly StripSlot[];
  readonly time: () => number;
  readonly paused?: () => boolean;
}

const KEPT = 24 * PREVIEW_FRAMES;

const NONE: Frames = Array.from({ length: PREVIEW_FRAMES }, () => Option.none());

const IDLE_TIMEOUT_MS = 100;

function scheduleIdle(run: () => void) {
  if ("requestIdleCallback" in globalThis) {
    const id = requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });

    return () => cancelIdleCallback(id);
  }

  const id = setTimeout(run, 0);

  return () => clearTimeout(id);
}

export function createCompositeStrip(paint: PaintSlot) {
  const pictures = new Map<string, string>();
  const partials = new Map<string, string>();
  const failed = new Set<string>();
  const listeners = new Set<() => void>();
  let target: StripTarget | undefined;
  let snapshot: Frames = NONE;
  let snapshotTarget: StripTarget | undefined;
  let active: AbortController | undefined;
  let cancelIdle: (() => void) | undefined;

  function cached(key: string) {
    const picture = pictures.get(key);

    if (picture === undefined) return undefined;

    pictures.delete(key);
    pictures.set(key, picture);

    return picture;
  }

  function build(next: StripTarget): Frames {
    return next.slots.map((slot) =>
      Option.fromUndefinedOr(cached(slot.key) ?? partials.get(slot.key)),
    );
  }

  function frames(next: StripTarget | undefined): Frames {
    if (!next) return NONE;

    if (snapshotTarget === next) return snapshot;

    snapshot = build(next);
    snapshotTarget = next;

    return snapshot;
  }

  function notify() {
    for (const listener of listeners) listener();
  }

  function refresh(next: StripTarget) {
    snapshot = build(next);
    snapshotTarget = next;
    notify();
  }

  function remember(key: string, picture: string) {
    pictures.delete(key);
    pictures.set(key, picture);
    const evicted: string[] = [];

    while (pictures.size > KEPT) {
      const oldest = pictures.keys().next().value;

      if (oldest === undefined) break;

      pictures.delete(oldest);
      evicted.push(oldest);
    }

    if (target && target.slots.some((slot) => slot.key === key || evicted.includes(slot.key)))
      refresh(target);
  }

  function nextMissing(next: StripTarget) {
    const shots = timeline(next.doc.film);
    const time = next.time();
    let chosen: StripSlot | undefined;
    let distance = Infinity;

    for (const slot of next.slots) {
      if (pictures.has(slot.key) || failed.has(slot.key)) continue;
      const shot = shots[slot.shot];

      if (!shot) continue;
      const gap = Math.abs(secondsAt(next.doc.film.fps, shot.from + slot.frame) - time);

      if (gap < distance) {
        distance = gap;
        chosen = slot;
      }
    }

    return chosen;
  }

  function playing(next: StripTarget) {
    return next.paused !== undefined && !next.paused();
  }

  function pump() {
    if (active || cancelIdle || !target) return;

    if (playing(target)) return;

    if (!nextMissing(target)) return;

    cancelIdle = scheduleIdle(() => {
      cancelIdle = undefined;
      start();
    });
  }

  function start() {
    if (active || !target) return;

    if (playing(target)) return;

    const current = target;
    const slot = nextMissing(current);

    if (!slot) return;

    const controller = new AbortController();
    active = controller;

    void paint(current.doc, slot, current.size, controller.signal)
      .then(
        ({ picture, complete }) => {
          if (controller.signal.aborted || active !== controller) return;

          if (complete) {
            partials.delete(slot.key);
            remember(slot.key, picture);
          } else {
            partials.set(slot.key, picture);
            failed.add(slot.key);

            if (target) refresh(target);
          }
        },
        () => {
          if (controller.signal.aborted || active !== controller) return;

          failed.add(slot.key);
        },
      )
      .finally(() => {
        if (active !== controller) return;

        active = undefined;
        pump();
      });
  }

  function stop() {
    cancelIdle?.();
    cancelIdle = undefined;
    active?.abort();
    active = undefined;
  }

  return {
    frames,
    resume() {
      pump();
    },
    watch(next: StripTarget, onChange: () => void) {
      listeners.add(onChange);

      if (target !== next) {
        target = next;
        partials.clear();
        failed.clear();
        stop();
      }

      pump();

      return () => {
        listeners.delete(onChange);

        if (listeners.size === 0) {
          target = undefined;
          partials.clear();
          failed.clear();
          stop();
        }
      };
    },
  };
}

export const compositeStrips = createCompositeStrip(createStripPainter());
