import { Option } from "effect";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { timeline, totalFrames, type LiveComposition } from "../../../../src/core/composition.ts";
import {
  compositeStrips,
  stripSize,
  stripSlots,
  type StripTarget,
} from "../../lib/composite-strip.ts";
import type { LiveFilm } from "../../lib/composition-clip.ts";
import { FRAMES, filmstrips, type Frames } from "../../lib/filmstrip.ts";
import { usePlayer, type Player } from "../../lib/player.ts";
import { percent } from "../../lib/target.ts";
import { reviewRanges, type TimelineWindow } from "../../lib/timeline-window.ts";
import type { Preview } from "../../lib/video-preview.ts";

/** Each slot of `strip`, or of `under` until its frame is drawn. */
const overlay = (strip: Frames, under: Frames): Frames =>
  strip.map((frame, slot) => Option.orElse(frame, () => under[slot] ?? Option.none()));

/**
 * Frames of `src` along the track, each as soon as it is drawn. Until the new file's frames
 * arrive, the previous file's stay under them, so an agent's rewrite does not blank the track.
 */
function useFilmstrip(
  src: string,
  { cached, pending, save, waiting }: Preview,
  zoom: TimelineWindow | undefined,
): Frames {
  const ready = !waiting && ((!pending && !cached) || !!zoom);

  const watch = useCallback(
    (onChange: () => void) =>
      ready ? filmstrips.watch(src, onChange, save, zoom) : () => undefined,
    [src, ready, save, zoom],
  );

  const frames = useSyncExternalStore(watch, () => filmstrips.frames(src, zoom));
  const [under, setUnder] = useState<{ src: string; frames: Frames }>({ src, frames: [] });

  if (under.src !== src)
    setUnder({ src, frames: overlay(filmstrips.frames(under.src), under.frames) });

  if (zoom) {
    if (!cached) return frames;

    return frames.map((frame, i) =>
      Option.orElse(frame, () => {
        const at = zoom.start + ((i + 0.5) / frames.length) * (zoom.end - zoom.start);

        return Option.fromUndefinedOr(
          cached.frames[Math.floor((at / cached.duration) * cached.frames.length)],
        );
      }),
    );
  }

  return cached ? cached.frames.map((frame) => Option.some(frame)) : overlay(frames, under.frames);
}

function useCompositeStrip(
  doc: LiveFilm | undefined,
  zoom: TimelineWindow | undefined,
  player: Player,
): Frames {
  const target = useMemo((): StripTarget | undefined => {
    if (!doc) return undefined;
    const size = stripSize(doc.film);

    return {
      doc,
      size,
      slots: stripSlots(doc, zoom, size),
      time: () => player.getState().time,
      paused: () => player.getState().paused,
    };
  }, [doc, zoom, player]);

  const watch = useCallback(
    (notify: () => void) => (target ? compositeStrips.watch(target, notify) : () => undefined),
    [target],
  );

  const frames = useSyncExternalStore(watch, () => compositeStrips.frames(target));
  const paused = usePlayer(player, (state) => state.paused);
  const item = doc ? `${doc.id}\0${doc.dir}` : undefined;

  useEffect(() => {
    if (paused) compositeStrips.resume();
  }, [paused]);

  const [shown, setShown] = useState<{
    item: string | undefined;
    pictures: ReadonlyArray<string | undefined>;
    frames: Frames;
  }>(() => ({
    item: undefined,
    pictures: Array.from({ length: FRAMES }, () => undefined),
    frames: Array.from({ length: FRAMES }, () => Option.none()),
  }));

  const current = frames.map(Option.getOrUndefined);

  const carried = current.map(
    (picture, index) => picture ?? (shown.item === item ? shown.pictures[index] : undefined),
  );

  const changed =
    shown.item !== item ||
    shown.pictures.length !== carried.length ||
    carried.some((picture, index) => picture !== shown.pictures[index]);

  if (changed) {
    const next = carried.map((picture) =>
      picture === undefined ? Option.none() : Option.some(picture),
    );

    setShown({ item, pictures: carried, frames: next });

    return next;
  }

  return shown.frames;
}

function CompositionStrip({
  composite,
  doc,
  frames,
  preview,
  zoom,
}: {
  composite: boolean;
  doc: LiveComposition;
  frames: Frames;
  preview: Player | undefined;
  zoom: TimelineWindow | undefined;
}) {
  const thumbnails = frames.some(Option.isSome);
  const rate = doc.film.fps.num / doc.film.fps.den;
  const first = zoom ? zoom.start * rate : 0;
  const last = zoom ? zoom.end * rate : totalFrames(doc.film);
  const length = last - first;

  const visible = (from: number, until: number) =>
    Math.max(0, Math.min(until, last) - Math.max(from, first));

  return (
    <div aria-hidden="true" className="pointer-events-none relative flex size-full">
      {thumbnails ? <FrameStrip frames={frames} preview={preview} /> : null}
      {timeline(doc.film).map(
        ({ scene, from, until }, index) =>
          from < last &&
          until > first && (
            <div
              key={scene.id}
              style={{
                "--fill": (composite ? thumbnails : thumbnails && (scene.video || doc.published))
                  ? "transparent"
                  : scene.background,
                "--frames": visible(from, until),
              }}
              className="@container relative flex min-w-0 flex-(--frames) items-center justify-center overflow-hidden border-r border-background/50 bg-(--fill) last:border-0"
            >
              <span className="hidden rounded-md bg-black/50 px-1.5 py-0.5 text-xs text-white tabular-nums @[30px]:block">
                {String(index + 1).padStart(2, "0")}
              </span>
            </div>
          ),
      )}
      {reviewRanges(doc.changes).map(
        ({ from, until }) =>
          from < last &&
          until > first && (
            <span
              key={from}
              style={{
                "--start": percent(Math.max(0, from - first) / length),
                "--span": percent(visible(from, until) / length),
              }}
              className="absolute top-0 left-(--start) h-1 w-(--span) min-w-px bg-brand"
            />
          ),
      )}
    </div>
  );
}

/** The frames side by side, each slot holding its place until its frame is drawn. */
function FrameStrip({ frames, preview }: { frames: Frames; preview: Player | undefined }) {
  const thumbs = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!preview) return;

    return preview.attachStrip((slot) => {
      const image = thumbs.current?.children[slot]?.querySelector("img");

      return image?.complete && image.naturalWidth ? image : undefined;
    });
  }, [preview]);

  return (
    <div ref={thumbs} className="pointer-events-none absolute inset-0 flex">
      {frames.map((frame, slot) => (
        // oxlint-disable-next-line react/no-array-index-key -- a slot is a fixed position on the track
        <div key={slot} className="h-full min-w-0 flex-1">
          {Option.isSome(frame) ? (
            <img
              src={frame.value}
              alt=""
              draggable={false}
              className="size-full animate-in object-cover duration-200 fade-in motion-reduce:animate-none"
            />
          ) : null}
        </div>
      ))}
    </div>
  );
}

export function TimelineStrip({
  player,
  live,
  playback,
  src,
  zoom,
}: {
  zoom: TimelineWindow | undefined;
  player: Player;
  live: LiveFilm | undefined;
  playback: Preview;
  src: string;
}) {
  const frames = useFilmstrip(
    playback.footage ?? src,
    live && !live.published && !playback.footage ? { ...playback, waiting: true } : playback,
    zoom,
  );

  const edited = live && !live.published && !playback.footage ? live : undefined;
  const samples = useCompositeStrip(edited, zoom, player);

  const preview = !zoom && playback.cached && (!live || playback.footage) ? player : undefined;

  return live ? (
    <CompositionStrip
      composite={edited !== undefined}
      preview={preview}
      doc={live}
      zoom={zoom}
      frames={edited ? samples : frames}
    />
  ) : (
    <FrameStrip frames={frames} preview={preview} />
  );
}
