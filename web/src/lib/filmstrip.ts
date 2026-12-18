import { Option } from "effect";

import {
  FRAME_HEIGHT,
  POSTER_EDGE,
  PREVIEW_FRAMES as FRAMES,
  type VideoPreview,
} from "../../../src/core/videoPreviewSchema.ts";
import type { Samples } from "./clip-frames.ts";
import type { TimelineWindow } from "./timeline-window.ts";

export { FRAMES };

type View = TimelineWindow | Samples;

type Still = Omit<VideoPreview, "fps" | "frames">;

export type SaveStrip = (preview: VideoPreview) => void;

/** Strips kept for videos no timeline shows, so going back to one shows its frames at once. */
const KEPT = 24;

/** One slot per thumbnail, filled as its frame is drawn. */
export type Frames = ReadonlyArray<Option.Option<string>>;

const EMPTY: Frames = Array.from({ length: FRAMES }, () => Option.none());

/**
 * Draw the frames in `slots` of `src`, in order, handing each to `onFrame` as soon as it is drawn.
 * Stops between frames once `wanted` turns false.
 */
export type Grab = (
  src: string,
  slots: ReadonlyArray<number>,
  onFrame: (slot: number, frame: string) => void,
  wanted: () => boolean,
  view?: View,
) => Promise<Still | void>;

interface Strip {
  frames: Frames;
  readonly watchers: Set<() => void>;
  grabbing: boolean;
  failed: boolean;
}

const keyOf = (src: string, view?: View) =>
  view && "samples" in view
    ? JSON.stringify(view.samples)
    : view
      ? `${src}#${view.start},${view.end}`
      : src;

const missing = (frames: Frames) =>
  frames.flatMap((frame, slot) => (Option.isNone(frame) ? [slot] : []));

/**
 * The frames of each video a timeline has shown. A strip outlives the timeline, so leaving a video
 * and coming back shows what was drawn and grabs only the rest, from where it stopped.
 */
export function filmstripStore(grab: Grab) {
  const strips = new Map<string, Strip>();
  const pictures = new Map<string, string>();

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

  function fill(src: string, strip: Strip, save: SaveStrip | undefined, view?: View) {
    const samples = view && "samples" in view ? view.samples : undefined;
    const slots = missing(strip.frames).filter((i) => !samples || !!samples[i]);

    if (strip.grabbing || strip.failed || slots.length === 0 || strip.watchers.size === 0) return;

    strip.grabbing = true;

    const onFrame = (slot: number, frame: string) => {
      const sample = samples?.[slot];

      if (sample) {
        if (pictures.size >= KEPT * FRAMES) pictures.delete(pictures.keys().next().value!);
        pictures.set(JSON.stringify(sample), frame);
      }

      strip.frames = strip.frames.map((old, index) => (index === slot ? Option.some(frame) : old));

      for (const notify of strip.watchers) notify();
    };

    grab(src, slots, onFrame, () => strip.watchers.size > 0, view).then(
      (still) => {
        strip.grabbing = false;

        if (!view && still && save && missing(strip.frames).length === 0) {
          save({ ...still, frames: strip.frames.flatMap(Option.toArray) });
        }

        // Watched again just after the last watcher left, too late for the grab to carry on.
        fill(src, strip, save, view);
      },
      // A file the browser cannot decode or draw just has no filmstrip; the track still works.
      () => {
        strip.grabbing = false;
        strip.failed = true;
      },
    );
  }

  return {
    frames: (src: string, view?: View): Frames => strips.get(keyOf(src, view))?.frames ?? EMPTY,

    watch(src: string, onChange: () => void, save?: SaveStrip, view?: View): () => void {
      const key = keyOf(src, view);

      const strip = strips.get(key) ?? {
        frames:
          view && "samples" in view
            ? view.samples.map((s) => Option.fromUndefinedOr(s && pictures.get(JSON.stringify(s))))
            : EMPTY,
        watchers: new Set(),
        grabbing: false,
        failed: false,
      };

      strip.watchers.add(onChange);
      touch(key, strip);
      fill(src, strip, save, view);

      return () => {
        strip.watchers.delete(onChange);
      };
    },
  };
}

/** Resolve on the element's next `event`, or reject if the file cannot be read. */
function once(target: HTMLMediaElement, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      target.removeEventListener(event, done);
      target.removeEventListener("error", failed);
      resolve();
    };

    const failed = () => {
      target.removeEventListener(event, done);
      target.removeEventListener("error", failed);
      reject(new Error(`Cannot read ${target.currentSrc}`));
    };

    target.addEventListener(event, done);
    target.addEventListener("error", failed);
  });
}

/**
 * Seek an off-screen video to each slot's moment and draw it as a small JPEG data URL. Every seek
 * decodes from the keyframe before it, so a frame of a heavy video takes a tenth of a second or so.
 */
const capture: Grab = async (src, slots, onFrame, wanted, view) => {
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "metadata";

  if (!src.startsWith("/")) video.crossOrigin = "anonymous";
  video.src = src;

  try {
    await once(video, "loadedmetadata");

    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");

    if (duration <= 0 || video.videoHeight === 0 || context === null) {
      throw new Error(`No frames to draw in ${src}`);
    }

    const { videoWidth: width, videoHeight: height } = video;
    let poster: string | undefined;

    if (!view && wanted()) {
      const scale = Math.min(1, POSTER_EDGE / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      video.currentTime = 0;
      await once(video, "seeked");
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      poster = canvas.toDataURL("image/jpeg", 0.8);
    }

    const planned = view && "samples" in view ? view.samples : undefined;
    const { start, end } = view && "start" in view ? view : { start: 0, end: duration };

    canvas.height = FRAME_HEIGHT;
    canvas.width = Math.max(1, Math.min(224, Math.round((FRAME_HEIGHT * width) / height)));

    for (const slot of slots) {
      if (!wanted()) return;

      video.currentTime = Math.min(
        planned ? planned[slot]!.time + 0.00001 : start + ((slot + 0.5) / FRAMES) * (end - start),
        Math.max(0, duration - 0.0001),
      );
      await once(video, "seeked");
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      onFrame(slot, canvas.toDataURL("image/jpeg", 0.6));
    }

    if (poster) return { poster, duration, width, height };
  } finally {
    // Let the browser drop the decoder now rather than whenever the element is collected.
    video.removeAttribute("src");
    video.load();
  }
};

const grabFrames: Grab = async (src, slots, onFrame, wanted, view) => {
  if (!view || !("samples" in view)) return capture(src, slots, onFrame, wanted, view);
  const groups = new Map<string, number[]>();

  for (const slot of slots) {
    const file = view.samples[slot]!.src;
    const group = groups.get(file) ?? [];
    group.push(slot);
    groups.set(file, group);
  }

  let failed = false;

  for (const [file, indices] of groups) {
    if (!wanted()) return;
    await capture(file, indices, onFrame, wanted, view).catch(() => {
      failed = true;
    });
  }

  if (failed) throw new Error("Unavailable timeline thumbnails");
};

export const filmstrips = filmstripStore(grabFrames);
