import type { Media } from "../../api.ts";

/**
 * A file's picture in the media strip: the writer's still when there is one, else a picture, else a
 * frame of the video. It sits beside the file's name as decoration, so it stays out of the
 * accessibility tree; Chromium names an unloaded or lazy video "Unable to play media."
 */
export function MediaThumbnail({
  src,
  media,
  waiting,
  poster,
}: {
  src: string;
  media: Pick<Media, "kind">;
  waiting: boolean;
  poster: string | undefined;
}) {
  const frame =
    "aspect-square w-full rounded-2xl bg-muted object-cover group-aria-pressed/media:ring-2 group-aria-pressed/media:ring-selection";

  if (poster) return <img src={poster} alt="" aria-hidden="true" className={frame} />;

  if (media.kind === "image")
    return <img src={src} alt="" loading="lazy" aria-hidden="true" className={frame} />;

  // `#t` shows a frame a little in, past a black first frame.
  return (
    <video
      crossOrigin={src.startsWith("/") ? undefined : "anonymous"}
      src={`${src}#t=0.5`}
      muted
      preload={waiting ? "none" : "metadata"}
      aria-hidden="true"
      className={frame}
    />
  );
}
