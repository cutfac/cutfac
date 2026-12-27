import { Option } from "effect";

import {
  pictureAt,
  sceneUsesGpuFeatures,
  secondsAt,
  timeline,
  totalFrames,
  type Composition,
} from "../../../src/core/composition.ts";
import { FRAME_HEIGHT, PREVIEW_FRAMES } from "../../../src/core/videoPreviewSchema.ts";
import {
  browserStripStorage,
  hashStripKey,
  stripCache,
  type StripCacheStorage,
} from "./composite-strip-cache.ts";
import { sourceUrl, type LiveFilm } from "./composition-clip.ts";
import { sceneStamps } from "./composition-paint.ts";
import type { Frames } from "./filmstrip.ts";
import { PreviewPressure } from "./gpu/gpu-preview-resources.ts";
import { onPreviewBusy, onPreviewIdle, previewBusy } from "./preview-priority.ts";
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
          src: sourceUrl(doc, shot.scene.video.src),
          time: secondsAt(doc.film.fps, pictureAt(shot.scene.video, local)),
        })
      : Option.none();

    const key = hashStripKey(
      JSON.stringify([
        doc.dir,
        doc.film.width,
        doc.film.height,
        doc.film.fps.num,
        doc.film.fps.den,
        size.width,
        size.height,
        local,
        shot.scene,
        sceneStamps(doc, shot.scene),
      ]),
    );

    return { key, shot: index, frame: local, video };
  });
}

export interface PaintResult {
  readonly picture: string;
  readonly complete: boolean;
}

export type PaintSlot = ((
  doc: LiveFilm,
  slot: StripSlot,
  size: StripSize,
  signal: AbortSignal,
) => Promise<PaintResult>) & {
  concurrency?: number;
  release?: () => Promise<void> | undefined;
};

export interface StripTarget {
  readonly doc: LiveFilm;
  readonly size: StripSize;
  readonly slots: readonly StripSlot[];
  readonly time: () => number;
  readonly paused?: () => boolean;
}

const KEPT = 24 * PREVIEW_FRAMES;

const NONE: Frames = Array.from({ length: PREVIEW_FRAMES }, () => Option.none());

const itemKey = (doc: LiveFilm) => `${doc.id}\0${doc.dir}`;

const scope = (doc: LiveFilm) => `${itemKey(doc)}\0${doc.owner ?? ""}\0`;

export function createCompositeStrip(paint: PaintSlot, storage?: StripCacheStorage) {
  const disk = storage && stripCache(storage);
  const hydrated = new Set<string>();
  const concurrency = paint.concurrency ?? 1;
  const pictures = new Map<string, string>();
  const partials = new Map<string, string>();
  const failed = new Set<string>();
  const listeners = new Set<() => void>();
  let target: StripTarget | undefined;
  let snapshot: Frames = NONE;
  let snapshotTarget: StripTarget | undefined;
  const inFlight = new Map<string, AbortController>();
  let gpuBusy = false;
  let pressure: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let animation: number | undefined;
  let first = true;
  let dirty = false;
  let unsubscribe: (() => void) | undefined;

  function cached(key: string) {
    const picture = pictures.get(key);

    if (picture === undefined) return undefined;

    pictures.delete(key);
    pictures.set(key, picture);

    return picture;
  }

  function build(next: StripTarget): Frames {
    const prefix = scope(next.doc);

    return next.slots.map((slot) =>
      Option.fromUndefinedOr(
        cached(prefix + slot.key) ?? (next === target ? partials.get(slot.key) : undefined),
      ),
    );
  }

  function frames(next: StripTarget | undefined): Frames {
    if (!next) return NONE;

    if (snapshotTarget === next) return snapshot;

    hydrate(next.doc);
    snapshot = build(next);
    snapshotTarget = next;

    return snapshot;
  }

  function notify() {
    animation = undefined;

    for (const listener of listeners) listener();
  }

  function refresh(next: StripTarget, done: boolean) {
    snapshot = build(next);
    snapshotTarget = next;

    if (first || done || typeof requestAnimationFrame === "undefined") {
      first = false;

      if (animation !== undefined) globalThis.cancelAnimationFrame?.(animation);
      notify();
    } else animation ??= requestAnimationFrame(notify);
  }

  function remember(key: string, picture: string) {
    pictures.delete(key);
    pictures.set(key, picture);

    while (pictures.size > KEPT) {
      const oldest = pictures.keys().next().value;

      if (oldest === undefined) break;

      pictures.delete(oldest);
    }
  }

  function hydrate(doc: LiveFilm) {
    const prefix = scope(doc);

    if (!disk || hydrated.has(prefix)) return;
    hydrated.add(prefix);

    if (hydrated.size > 24) {
      const oldest = hydrated.keys().next().value;

      if (oldest !== undefined) hydrated.delete(oldest);
    }

    for (const [key, picture] of disk.load(itemKey(doc), doc.owner ?? "")) {
      if (!pictures.has(prefix + key)) remember(prefix + key, picture);
    }
  }

  function persist() {
    if (!dirty || !disk || !target) return;
    dirty = false;
    const { doc } = target;
    const prefix = scope(doc);
    const entries: [string, string][] = [];

    for (const [key, picture] of pictures) {
      if (key.startsWith(prefix)) entries.push([key.slice(prefix.length), picture]);
    }

    disk.save(itemKey(doc), doc.owner ?? "", entries);
  }

  function nextMissing(next: StripTarget) {
    const shots = timeline(next.doc.film);
    const time = next.time();
    const prefix = scope(next.doc);
    let chosen: StripSlot | undefined;
    let distance = Infinity;

    for (const slot of next.slots) {
      if (pictures.has(prefix + slot.key) || failed.has(slot.key) || inFlight.has(slot.key))
        continue;
      const shot = shots[slot.shot];

      if (!shot || (gpuBusy && sceneUsesGpuFeatures(shot.scene))) continue;
      const gap = Math.abs(secondsAt(next.doc.film.fps, shot.from + slot.frame) - time);

      if (gap < distance) {
        distance = gap;
        chosen = slot;
      }
    }

    return chosen;
  }

  function blocked(next: StripTarget) {
    return previewBusy() || (next.paused !== undefined && !next.paused());
  }

  function pump() {
    if (inFlight.size || timer !== undefined || pressure || !target || blocked(target)) return;

    if (nextMissing(target)) timer = setTimeout(start, 0);
  }

  function start() {
    timer = undefined;

    while (inFlight.size < concurrency) {
      if (!target || pressure || blocked(target)) break;
      const slot = nextMissing(target);

      if (!slot) break;
      void run(target, slot);
    }
  }

  async function run(current: StripTarget, slot: StripSlot) {
    const controller = new AbortController();
    const scene = current.doc.film.scenes[slot.shot];
    const gpu = scene && sceneUsesGpuFeatures(scene);

    if (gpu) gpuBusy = true;
    inFlight.set(slot.key, controller);
    let changed = false;

    try {
      const { picture, complete } = await paint(current.doc, slot, current.size, controller.signal);

      if (controller.signal.aborted) return;

      if (complete) {
        remember(scope(current.doc) + slot.key, picture);
        dirty = true;
      } else {
        partials.set(slot.key, picture);
        failed.add(slot.key);
      }

      changed = true;
    } catch (error) {
      if (controller.signal.aborted) return;

      if (error instanceof PreviewPressure) {
        const pending = stop();
        const waiting = new AbortController();
        pressure = waiting;
        await pending;

        if (!waiting.signal.aborted)
          error.onAvailable(waiting.signal, () => {
            if (pressure !== waiting) return;
            pressure = undefined;
            pump();
          });

        return;
      }

      failed.add(slot.key);
    }

    inFlight.delete(slot.key);

    if (gpu) gpuBusy = false;
    const done = !inFlight.size && !nextMissing(current);

    if (done) {
      void paint.release?.();
      persist();
    }

    if (changed || (done && animation !== undefined)) refresh(current, done);

    if (!done && target === current && timer === undefined) start();
  }

  function stop() {
    clearTimeout(timer);
    timer = undefined;

    if (animation !== undefined) {
      globalThis.cancelAnimationFrame?.(animation);
      animation = undefined;

      if (listeners.size > 0) notify();
    }

    pressure?.abort();
    pressure = undefined;

    for (const controller of inFlight.values()) controller.abort();
    inFlight.clear();
    gpuBusy = false;
    persist();

    return paint.release?.();
  }

  return {
    frames,
    resume() {
      pump();
    },
    watch(next: StripTarget, onChange: () => void) {
      if (!unsubscribe) {
        const offBusy = onPreviewBusy(() => {
          void stop();
        });

        const offIdle = onPreviewIdle(pump);
        unsubscribe = () => {
          offBusy();
          offIdle();
        };
      }

      listeners.add(onChange);

      if (target !== next) {
        if (target) void stop();
        target = next;
        first = true;
        hydrate(next.doc);
        partials.clear();
        failed.clear();
      }

      pump();

      return () => {
        listeners.delete(onChange);

        if (listeners.size === 0) {
          unsubscribe?.();
          unsubscribe = undefined;
          void stop();
          target = undefined;
          snapshotTarget = undefined;
          snapshot = NONE;
          partials.clear();
          failed.clear();
        }
      };
    },
  };
}

export const compositeStrips = createCompositeStrip(createStripPainter(), browserStripStorage());
