import { useLayoutEffect, useRef } from "react";

import { mediaStamp } from "../../../../src/core/videoPreviewSchema.ts";
import { PLAYBACK_SCHEME } from "../../../../src/playback.ts";
import type { Media } from "../../api.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { FrameSeeker, PRIME_PLAYBACK_MS, SEEK_FALLBACK_MS } from "../../lib/frame-seeker.ts";
import { seekVideo, type Player } from "../../lib/player.ts";
import { PreviewFrames } from "../../lib/preview-frames.ts";
import { drawScrubFrame, ScrubFrames } from "../../lib/scrub-preview.ts";

interface Props {
  id: string;
  media: Media | undefined;
  player: Player;
  src: string;
  poster: string | undefined;
}

export function SourceVideo({ id, media, player, src, poster }: Props) {
  const { previews } = useEditorSession();
  const ref = useRef<HTMLVideoElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const file = media?.name;
  const stamp = media && mediaStamp(media);

  useLayoutEffect(() => {
    const video = ref.current;
    const canvas = overlay.current;

    if (!video) return;

    if (!file || !stamp || !canvas) return player.attach(video);

    const source = { id, assets: { [file]: stamp } };
    const ctx = canvas.getContext("2d", { alpha: false });

    if (!ctx) return player.attach(video);
    let showing: number | undefined;
    let ahead = 1;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const stills = previews?.footage ?? new PreviewFrames(24 * 1024 * 1024);

    const pages = new ScrubFrames(
      () => {
        if (showing !== undefined && player.scrubbing) show(showing);
      },
      player.stripFrame,
      previews?.sheets,
    );

    const seeker = new FrameSeeker(() => {
      if (showing !== undefined && !seek(showing)) {
        seekVideo(video, showing);
        release();
      }
    });

    const warm = () => {
      if (!video.paused || !(video.duration > 0)) return;
      seeker.warm(src);
      pages.warm(source, file, showing ?? video.currentTime, video.duration);
    };

    const hide = () => {
      if (showing === undefined || Math.abs(video.currentTime - showing) < 0.00002) {
        canvas.hidden = true;

        if (showing !== undefined && seeker.matches(showing)) seeker.cancel();

        if (!player.scrubbing && !video.error) warm();
      }
    };

    const resize = (width: number, height: number) => {
      if (canvas.width !== width) canvas.width = width;

      if (canvas.height !== height) canvas.height = height;
    };

    const thumbnail = (time: number, direction: number) => {
      const quick = pages.get(source, file, time, video.duration, direction);

      if (!quick) return false;
      resize(quick.width, quick.height);
      drawScrubFrame(ctx, quick, quick.width, quick.height);
      canvas.hidden = false;

      return true;
    };

    const show = (time: number) => {
      if (seeker.matches(time)) return seek(time);

      if (showing !== undefined && time !== showing) ahead = Math.sign(time - showing);
      showing = time;
      clearTimeout(settle);
      seeker.cancel();
      const visible = thumbnail(time, ahead);

      if (!visible && !seeker.available) {
        canvas.hidden = true;

        return false;
      }

      settle = setTimeout(() => seekVideo(video, time), 65);

      return true;
    };

    const seek = (time: number) => {
      clearTimeout(settle);

      if (
        video.readyState < video.HAVE_METADATA ||
        time >= video.duration ||
        (!video.seeking && Math.abs(video.currentTime - time) < 0.00002)
      )
        return false;

      if (showing !== time) pages.release();
      showing = time;
      seeker.warm(src);
      const width = Math.min(video.videoWidth, Math.round(video.clientWidth * devicePixelRatio));

      if (!width) return false;
      const height = Math.max(1, Math.round((width * video.videoHeight) / video.videoWidth));
      const key = `${src}:${time}:${width}x${height}`;
      const cached = stills.get(key);

      if (cached) seeker.cancel();
      const frame = cached ?? seeker.seek(time);

      if (!frame) return false;

      if (frame === "pending") {
        thumbnail(time, 0);
        settle = setTimeout(() => seekVideo(video, time), SEEK_FALLBACK_MS);
      } else {
        resize(width, height);
        ctx.drawImage(frame, 0, 0, width, height);
        canvas.hidden = false;

        if (!cached) stills.remember(key, canvas);
        settle = setTimeout(() => seekVideo(video, time), PRIME_PLAYBACK_MS);
        warm();
      }

      return true;
    };

    const release = () => {
      clearTimeout(settle);
      showing = undefined;
      seeker.cancel();

      if (!video.seeking) hide();
    };

    const play = () => {
      seeker.dispose();
      pages.release();
    };

    const detach = player.attach(video, {
      show,
      seek,
      release,
      prefetch: (time) => seeker.prefetch(time),
    });

    video.addEventListener("loadeddata", warm);
    video.addEventListener("pause", warm);
    video.addEventListener("play", play);
    video.addEventListener("seeked", hide);
    video.addEventListener("error", hide);
    warm();

    return () => {
      video.removeEventListener("loadeddata", warm);
      video.removeEventListener("pause", warm);
      video.removeEventListener("play", play);
      video.removeEventListener("seeked", hide);
      video.removeEventListener("error", hide);
      clearTimeout(settle);
      canvas.hidden = true;
      pages.dispose();
      seeker.dispose();

      if (!previews) stills.dispose();
      detach?.();
    };
  }, [file, id, stamp, player, src, previews]);

  return (
    <>
      {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- the user's own footage in edit */}
      <video
        ref={ref}
        crossOrigin={src.startsWith(`${PLAYBACK_SCHEME}:`) ? "anonymous" : undefined}
        src={src}
        poster={poster}
        playsInline
        preload="auto"
        className="size-full object-contain"
      />
      {file && (
        <canvas
          ref={overlay}
          aria-hidden="true"
          hidden
          className="pointer-events-none absolute inset-0 size-full"
        />
      )}
    </>
  );
}
