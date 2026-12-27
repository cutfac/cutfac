import { Option } from "effect";

import {
  FRAME_HEIGHT,
  POSTER_EDGE,
  PREVIEW_FRAMES as FRAMES,
  type VideoPreview,
} from "../../../src/core/videoPreviewSchema.ts";
import type { TimelineWindow } from "./timeline-window.ts";

export { FRAMES };

type Still = Omit<VideoPreview, "fps" | "frames">;

export type SaveStrip = (preview: VideoPreview) => void;

/** Strips kept for videos no timeline shows, so going back to one shows its frames at once. */
const KEPT = 24;

/** One slot per thumbnail, filled as its frame is drawn. */
export type Frames = ReadonlyArray<Option.Option<string>>;

const EMPTY: Frames = Array.from({ length: FRAMES }, () => Option.none());

export type Grab = (
  src: string,
  slots: ReadonlyArray<number>,
  onFrame: (slot: number, frame: string) => void,
  wanted: () => boolean,
  view?: TimelineWindow,
  signal?: AbortSignal,
) => Promise<Still | void>;

interface Strip {
  frames: Frames;
  readonly watchers: Set<() => void>;
  grabbing: AbortController | undefined;
  failed: boolean;
}

const keyOf = (src: string, view?: TimelineWindow) =>
  view ? `${src}#${view.start},${view.end}` : src;

const missing = (frames: Frames) =>
  frames.flatMap((frame, slot) => (Option.isNone(frame) ? [slot] : []));

/**
 * The frames of each video a timeline has shown. A strip outlives the timeline, so leaving a video
 * and coming back shows what was drawn and grabs only the rest, from where it stopped.
 */
export function filmstripStore(grab: Grab) {
  const strips = new Map<string, Strip>();

  /** Most recently watched last; past `KEPT`, drop the oldest strips nothing is watching or grabbing. */
  function touch(src: string, strip: Strip) {
    strips.delete(src);
    strips.set(src, strip);

    let excess = strips.size - KEPT;

    for (const [key, old] of strips) {
      if (excess <= 0) break;

      if (old.watchers.size === 0 && !old.grabbing) {
        strips.delete(key);
        excess--;
      }
    }
  }

  function fill(src: string, strip: Strip, save: SaveStrip | undefined, view?: TimelineWindow) {
    const slots = missing(strip.frames);

    if (strip.grabbing || strip.failed || slots.length === 0 || strip.watchers.size === 0) return;

    const controller = new AbortController();
    strip.grabbing = controller;

    const onFrame = (slot: number, frame: string) => {
      strip.frames = strip.frames.map((old, index) => (index === slot ? Option.some(frame) : old));

      for (const notify of strip.watchers) notify();
    };

    grab(src, slots, onFrame, () => strip.watchers.size > 0, view, controller.signal).then(
      (still) => {
        strip.grabbing = undefined;

        if (!view && still && save && missing(strip.frames).length === 0) {
          save({ ...still, frames: strip.frames.flatMap(Option.toArray) });
        }

        // Watched again just after the last watcher left, too late for the grab to carry on.
        fill(src, strip, save, view);
      },
      // A file the browser cannot decode or draw just has no filmstrip; the track still works.
      () => {
        strip.grabbing = undefined;

        if (controller.signal.aborted) fill(src, strip, save, view);
        else strip.failed = true;
      },
    );
  }

  return {
    frames: (src: string, view?: TimelineWindow): Frames =>
      strips.get(keyOf(src, view))?.frames ?? EMPTY,

    watch(src: string, onChange: () => void, save?: SaveStrip, view?: TimelineWindow): () => void {
      const key = keyOf(src, view);

      const strip = strips.get(key) ?? {
        frames: EMPTY,
        watchers: new Set(),
        grabbing: undefined,
        failed: false,
      };

      strip.watchers.add(onChange);
      touch(key, strip);
      fill(src, strip, save, view);

      return () => {
        strip.watchers.delete(onChange);
        const controller = strip.grabbing;

        if (controller && strip.watchers.size === 0)
          queueMicrotask(() => {
            if (strip.watchers.size === 0) controller.abort();
          });
      };
    },
  };
}

/** Resolve on the element's next `event`, or reject if the file cannot be read. */
function once(target: HTMLMediaElement, event: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();

    const cleanup = () => {
      target.removeEventListener(event, done);
      target.removeEventListener("error", failed);
      signal.removeEventListener("abort", aborted);
    };

    const done = () => {
      cleanup();
      resolve();
    };

    const aborted = () => {
      cleanup();
      reject(signal.reason);
    };

    const failed = () => {
      cleanup();
      reject(new Error(`Cannot read ${target.currentSrc}`));
    };

    target.addEventListener(event, done);
    target.addEventListener("error", failed);
    signal.addEventListener("abort", aborted);
  });
}

const capture: Grab = async (src, slots, onFrame, wanted, view, signal) => {
  if (!wanted() || signal?.aborted) return;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  const active = () => !controller.signal.aborted && wanted();
  const pending = new Map<number, string>();
  let scheduled: number | undefined;
  let first = true;

  function flush() {
    scheduled = undefined;

    for (const [slot, frame] of pending) onFrame(slot, frame);
    pending.clear();
  }

  function emit(slot: number, frame: string) {
    if (first || typeof requestAnimationFrame === "undefined") {
      first = false;
      onFrame(slot, frame);
    } else {
      pending.set(slot, frame);
      scheduled ??= requestAnimationFrame(flush);
    }
  }

  let cursor = 0;

  async function worker(posterSlot: boolean) {
    const video = document.createElement("video");

    try {
      video.muted = true;
      video.preload = "metadata";
      video.playsInline = true;

      if (!src.startsWith("/")) video.crossOrigin = "anonymous";
      video.src = src;

      await once(video, "loadedmetadata", controller.signal);

      if (!active()) return;

      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d", { alpha: false });

      if (duration <= 0 || video.videoHeight === 0 || context === null) {
        throw new Error(`No frames to draw in ${src}`);
      }

      const { videoWidth: width, videoHeight: height } = video;
      let poster: string | undefined;

      if (posterSlot) {
        const scale = Math.min(1, POSTER_EDGE / Math.max(width, height));
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        video.currentTime = 0;
        await once(video, "seeked", controller.signal);

        if (!active()) return;
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        poster = canvas.toDataURL("image/jpeg", 0.8);
      }

      const { start, end } = view ?? { start: 0, end: duration };

      canvas.height = FRAME_HEIGHT;
      canvas.width = Math.max(1, Math.min(224, Math.round((FRAME_HEIGHT * width) / height)));

      while (active()) {
        const slot = slots[cursor++];

        if (slot === undefined) break;

        video.currentTime = Math.min(
          start + ((slot + 0.5) / FRAMES) * (end - start),
          Math.max(0, duration - 0.0001),
        );
        await once(video, "seeked", controller.signal);

        if (!active()) return;
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        emit(slot, canvas.toDataURL("image/jpeg", 0.6));
      }

      if (poster) return { poster, duration, width, height };
    } finally {
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
  }

  const count = Math.min(4, Math.max(1, slots.length));

  try {
    const jobs = Array.from({ length: count }, (_, index) => worker(index === 0 && !view));

    const [still] = await Promise.all(jobs);

    if (active()) return still;
  } catch (error) {
    if (active()) {
      cancel();
      throw error;
    }
  } finally {
    signal?.removeEventListener("abort", cancel);

    if (scheduled !== undefined) globalThis.cancelAnimationFrame?.(scheduled);
    flush();
  }
};

export const filmstrips = filmstripStore(capture);
