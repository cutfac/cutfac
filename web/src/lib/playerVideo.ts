import type { Loop, PlayerState } from "./playerState.ts";

/** The file a URL points at, without the `?v=` that busts the cache after an agent rewrites it. */
export const pathOf = (url: string) => url.split("?")[0] ?? url;

// Chromium truncates native seeks to microseconds and can show the previous frame at a cut.
export function seekVideo(video: HTMLVideoElement, time: number) {
  const inside = time > 0 ? time + 0.00001 : 0;
  const at = Number.isFinite(video.duration) ? Math.min(video.duration, inside) : inside;

  if (Math.abs(video.currentTime - at) > 0.000002) video.currentTime = at;
}

export interface VideoHandlers {
  readonly metadata: () => void;
  readonly data: () => void;
  readonly error: () => void;
  readonly time: () => void;
  readonly play: () => void;
  readonly stop: () => void;
  readonly reset: () => void;
}

/** Subscribe to the media events the player reads, returning the cleanup that removes them. */
export const bindVideo = (video: HTMLVideoElement, handlers: VideoHandlers) => {
  video.addEventListener("loadedmetadata", handlers.metadata);
  video.addEventListener("loadeddata", handlers.data);
  video.addEventListener("error", handlers.error);
  video.addEventListener("durationchange", handlers.time);
  video.addEventListener("play", handlers.play);
  video.addEventListener("pause", handlers.stop);
  video.addEventListener("ended", handlers.stop);
  video.addEventListener("timeupdate", handlers.time);
  video.addEventListener("seeked", handlers.time);
  video.addEventListener("emptied", handlers.reset);
  video.addEventListener("volumechange", handlers.time);

  return () => {
    video.removeEventListener("loadedmetadata", handlers.metadata);
    video.removeEventListener("loadeddata", handlers.data);
    video.removeEventListener("error", handlers.error);
    video.removeEventListener("durationchange", handlers.time);
    video.removeEventListener("play", handlers.play);
    video.removeEventListener("pause", handlers.stop);
    video.removeEventListener("ended", handlers.stop);
    video.removeEventListener("timeupdate", handlers.time);
    video.removeEventListener("seeked", handlers.time);
    video.removeEventListener("emptied", handlers.reset);
    video.removeEventListener("volumechange", handlers.time);
  };
};

/** Copy the element's state, wrapping a playing loop that ran past its end. */
export const readVideoState = (
  video: HTMLVideoElement,
  current: PlayerState,
  options: { preview: boolean; scrubbing: boolean; reset: boolean; loop: Loop | undefined },
): PlayerState => {
  if (options.loop !== undefined && !video.paused && video.currentTime >= options.loop.end) {
    seekVideo(video, options.loop.start);
  }

  const ratio = video.videoHeight > 0 ? video.videoWidth / video.videoHeight : undefined;

  return {
    time:
      options.preview ||
      options.scrubbing ||
      (video.paused && Math.abs(video.currentTime - current.time) < 0.00002)
        ? current.time
        : video.currentTime,
    settledSrc: options.reset ? undefined : current.settledSrc,
    duration: Number.isFinite(video.duration) ? video.duration : 0,
    paused: video.paused,
    muted: video.muted,
    ratio,
  };
};
