import { useEffect, useLayoutEffect, useRef, useMemo, useState, type PointerEvent } from "react";

import type { Region } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import type { LiveFilm } from "../../lib/composition-clip.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { usePlayer, type Player } from "../../lib/player.ts";
import type { Pin } from "../../lib/requests.ts";
import {
  anchorOf,
  clampUnit,
  outsideRange,
  percent,
  targetOf,
  type Target,
} from "../../lib/target.ts";
import { formatEdge, formatTime } from "../../lib/time.ts";
import { rulerLabels, rulerTicks } from "../../lib/timeline-ruler.ts";
import { cutTimes, timeOnTrack, type TimelineWindow } from "../../lib/timeline-window.ts";
import type { Preview } from "../../lib/video-preview.ts";
import { PinBadge } from "./pin.tsx";
import { TimelineStrip } from "./timeline-strip.tsx";

interface Scrub {
  /**
   * Moving the playhead only, grabbed by its head or the ruler; dragging out a range; or moving one
   * edge of the selected range.
   */
  readonly mode: "seek" | "select" | "edge";
  /** Where a range drag began, or for an edge, the other edge, which stays put. */
  readonly from: number;
  /** Past the wobble threshold: a range is being dragged out, not a click. */
  readonly dragging: boolean;
  readonly x: number;
  /** Where the pointer is, unrounded, so the drawn range follows it smoothly. */
  readonly to?: number;
}

/**
 * What a press on the timeline grabbed: the playhead's head or the ruler, an edge of the selection,
 * or the frames.
 */
function grab(grabbed: Element | undefined, at: number, x: number, target: Target): Scrub {
  if (grabbed?.closest("[data-grip]") != null)
    return { mode: "seek", from: at, dragging: false, x };

  const edge = grabbed?.closest<HTMLElement>("[data-edge]")?.dataset.edge;

  if (edge === undefined || target.start === undefined)
    return { mode: "select", from: at, dragging: false, x };

  const from = edge === "start" ? (target.end ?? target.start) : target.start;

  return { mode: "edge", from, dragging: true, x };
}

/** The range to draw: the one being dragged, where the pointer is, else the selected one. */
function drawnRange(scrub: Scrub | undefined, target: Target): Target {
  if (scrub?.mode === "seek" || scrub?.to === undefined) return target;

  return { start: Math.min(scrub.from, scrub.to), end: Math.max(scrub.from, scrub.to) };
}

/** The playhead holds still while a range is dragged out (where it began) or an edge moves. */
function pinnedAt(scrub: Scrub | undefined, target: Target): number | undefined {
  if (scrub?.mode === "select") return scrub.from;

  if (scrub?.mode === "edge") return target.start;

  return undefined;
}

interface TimelineProps {
  live?: LiveFilm | undefined;
  player: Player;
  src: string;
  playback: Preview;
  target: Target;
  /** A past request's range and box, drawn dashed while the user looks at it. */
  ghost: Target | undefined;
  onRange: (from: number, to?: number) => void;
  /** A range was dragged out: the moment to start typing what should change in it. */
  onMarked: () => void;
  /** A plain click on the frames outside the selected range, which lets go of it. */
  onUnmarked: () => void;
  /** The requests on this video still in play, numbered where they point. */
  pins: ReadonlyArray<Pin>;
}

/**
 * The video's length as a strip of frames under a thin ruler. Click to jump, which outside the
 * selection lets go of it; drag across the frames to select the part an edit is about; drag the
 * playhead's head or the ruler to move through the video without selecting. The selection shows in the editor's one colour, with the box's frame as
 * a diamond on top.
 */
export function Timeline({
  live,
  player,
  src,
  playback,
  target,
  ghost,
  onRange,
  onMarked,
  onUnmarked,
  pins,
}: TimelineProps) {
  const duration = usePlayer(player, (state) => state.duration);

  const [zoom, setZoom] = useSessionField("zoom");
  const cuts = useMemo(() => cutTimes(live?.film), [live?.film]);
  const view = zoom ?? { start: 0, end: duration };
  const span = view.end - view.start;

  const strip = (
    <TimelineStrip player={player} zoom={zoom} live={live} src={src} playback={playback} />
  );

  const [scrub, setScrub] = useState<Scrub | undefined>(undefined);
  const [hover, setHover] = useState<number | undefined>(undefined);

  useEffect(() => {
    if (hover === undefined || scrub) return;
    const timer = setTimeout(() => player.prefetch(hover), 45);

    return () => clearTimeout(timer);
  }, [hover, scrub, player]);

  useEffect(() => {
    if (!zoom || duration <= 0) return;

    const follow = () => {
      const { time } = player.getState();

      if (zoom.end > duration || time < zoom.start - 0.001 || time > zoom.end + 0.001)
        setZoom(undefined);
    };

    return player.subscribe(follow);
  }, [duration, zoom, player, setZoom]);

  // Until the video says how long it is, the same shape holds the timeline's place.
  if (duration <= 0) {
    return (
      <div className="flex flex-col gap-1">
        <div className="h-6" />
        <div className="relative h-14 overflow-hidden rounded-2xl bg-muted">{strip}</div>
      </div>
    );
  }

  const timeAt = (event: PointerEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();

    return timeOnTrack(
      view,
      event.clientX - rect.left,
      rect.width,
      playback.fps,
      event.altKey ? [] : cuts,
    );
  };

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;

    event.currentTarget.setPointerCapture(event.pointerId);
    const at = timeAt(event);

    setScrub(
      grab(event.target instanceof Element ? event.target : undefined, at, event.clientX, target),
    );
    player.pause();
    player.seek(at);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const at = timeAt(event);
    setHover(at);

    if (scrub === undefined) return;

    if (scrub.mode === "seek") {
      player.scrub(at);

      return;
    }

    const dragging = scrub.dragging || Math.abs(event.clientX - scrub.x) > 4;

    if (dragging) {
      onRange(scrub.from, at);
      setScrub({ ...scrub, dragging, to: at });
    }

    player.scrub(at);
  }

  function onPointerUp() {
    player.endScrub();

    if (scrub === undefined) return;

    setScrub(undefined);

    if (
      scrub.mode === "select" &&
      !scrub.dragging &&
      outsideRange(target, scrub.from, playback.fps)
    ) {
      onUnmarked();

      return;
    }

    if (scrub.mode === "seek" || !scrub.dragging) return;

    // Back to the start, so play shows the selection from its beginning.
    player.seek(target.start ?? scrub.from);
    onMarked();
  }

  const fraction = (seconds: number) => percent((seconds - view.start) / span);
  const length = (seconds: number) => percent(seconds / span);
  const range = drawnRange(scrub, target);

  return (
    <div className="flex flex-col gap-1.5 select-none">
      <div
        // Pointer only: the keyboard has I, O and the arrow keys for the same moves.
        aria-hidden="true"
        // The captured pointer takes this element's cursor, so it keeps the one the drag began with.
        data-scrub={scrub?.mode}
        className="relative flex touch-none flex-col gap-1 data-[scrub=edge]:cursor-ew-resize data-[scrub=seek]:cursor-ew-resize data-[scrub=select]:cursor-text"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          player.endScrub();
          setScrub(undefined);
        }}
        onPointerLeave={() => setHover(undefined)}
      >
        <Ruler view={view} />
        {hover === undefined || scrub !== undefined ? null : (
          // Above the ruler, as a video player's scrubber shows it, so it covers none of the frames.
          <span
            style={{ "--at": fraction(hover) }}
            data-edge={
              hover < view.start + span * 0.06
                ? "start"
                : hover > view.start + span * 0.94
                  ? "end"
                  : "mid"
            }
            className="pointer-events-none absolute bottom-full left-(--at) mb-1 -translate-x-1/2 rounded-md bg-popover px-1.5 py-0.5 text-xs text-popover-foreground tabular-nums shadow-sm ring-1 ring-foreground/10 data-[edge=end]:-translate-x-full data-[edge=start]:translate-x-0"
          >
            {formatEdge(hover)}
          </span>
        )}
        <div className="group/track relative h-14 cursor-text overflow-hidden rounded-2xl bg-muted">
          {strip}
          {ghost?.start === undefined ? null : (
            <Span
              start={fraction(ghost.start)}
              width={length((ghost.end ?? ghost.start) - ghost.start)}
              ghost
              point={false}
            />
          )}
          {range.start === undefined ? null : (
            <Span
              start={fraction(range.start)}
              width={length((range.end ?? range.start) - range.start)}
              ghost={false}
              point={range.end === undefined}
            />
          )}
          {target.region === undefined ? null : (
            <BoxMarker at={fraction(target.region.at)} region={target.region} />
          )}
          {hover === undefined || scrub !== undefined ? null : (
            <div
              style={{ "--at": fraction(hover) }}
              className="pointer-events-none absolute inset-y-0 left-(--at) w-px bg-foreground/40"
            />
          )}
          {pins.map((pin) => {
            const at = anchorOf(targetOf(pin.feedback));

            return at === undefined ? null : (
              <PinBadge
                key={pin.feedback.id}
                pin={pin}
                style={{ "--at": fraction(at) }}
                className="pointer-events-none absolute bottom-1 left-(--at) -translate-x-1/2 scale-90"
              />
            );
          })}
        </div>
        <Playhead
          player={player}
          start={view.start}
          duration={span}
          pinned={pinnedAt(scrub, target)}
        />
      </div>
    </div>
  );
}

/**
 * A range (or point) on the track. Each edge of the selected one drags to move it; a point drags
 * out into a range.
 */
function Span({
  start,
  width,
  ghost,
  point,
}: {
  start: string;
  width: string;
  ghost: boolean;
  point: boolean;
}) {
  return (
    <div
      style={{ "--start": start, "--width": width }}
      data-ghost={ghost}
      className="pointer-events-none absolute inset-y-0 left-(--start) w-(--width) min-w-0.5 border-x-2 border-selection bg-selection/30 data-[ghost=true]:border-dashed data-[ghost=true]:bg-selection/10"
    >
      {ghost ? null : (
        <>
          {point ? null : <EdgeGrip edge="start" />}
          <EdgeGrip edge="end" />
        </>
      )}
    </div>
  );
}

/** An edge's border is the grip: a strip a little wider than it, with the resize cursor. */
function EdgeGrip({ edge }: { edge: "start" | "end" }) {
  return (
    <div
      data-edge={edge}
      className="pointer-events-auto absolute inset-y-0 w-3 cursor-ew-resize data-[edge=end]:-right-2 data-[edge=start]:-left-2"
    />
  );
}

function BoxMarker({ at, region }: { at: string; region: Region }) {
  const t = useMessages();

  return (
    <div
      style={{ "--at": at }}
      title={t.target.boxMarker(formatTime(region.at))}
      className="pointer-events-none absolute top-1 left-(--at) size-2.5 -translate-x-1/2 rotate-45 rounded-xs bg-selection ring-2 ring-background"
    />
  );
}

/** A strip of time labels and ticks above the frames; dragging it moves the playhead without selecting. */
function Ruler({ view }: { view: TimelineWindow }) {
  const ruler = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const duration = view.end - view.start;

  useLayoutEffect(() => {
    const node = ruler.current;

    if (node === null) return;

    const measure = () => setWidth(node.clientWidth);

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);

    return () => observer.disconnect();
  }, []);

  const ticks = rulerTicks(view);
  const labels = rulerLabels(view, width);

  return (
    <div ref={ruler} data-grip="" className="relative h-6 cursor-ew-resize overflow-clip">
      {ticks.map(({ at, major }) => (
        <div
          key={at}
          style={{ "--at": percent(clampUnit((at - view.start) / duration)) }}
          data-major={major}
          className="pointer-events-none absolute bottom-0 left-(--at) h-1 w-px -translate-x-1/2 bg-muted-foreground/40 data-[major=true]:h-2 data-[major=true]:bg-muted-foreground/70"
        />
      ))}
      {labels.map(({ at, text }) => {
        const fraction = clampUnit((at - view.start) / duration);

        return (
          <span
            key={at}
            aria-hidden="true"
            style={{ "--at": percent(fraction) }}
            data-edge={fraction < 0.06 ? "start" : fraction > 0.94 ? "end" : "mid"}
            className="pointer-events-none absolute bottom-2.5 left-(--at) -translate-x-1/2 text-xs leading-none text-muted-foreground tabular-nums data-[edge=end]:-translate-x-full data-[edge=start]:translate-x-0"
          >
            {text}
          </span>
        );
      })}
    </div>
  );
}

function Playhead({
  start,
  player,
  duration,
  pinned,
}: {
  player: Player;
  duration: number;
  start: number;
  pinned: number | undefined;
}) {
  const head = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = head.current;

    if (!node) return;

    const move = () => {
      node.style.transform = `translateX(${percent(clampUnit(((pinned ?? player.getState().time) - start) / duration))})`;
    };

    move();

    return player.subscribe(move);
  }, [player, start, duration, pinned]);

  return (
    <div className="pointer-events-none absolute inset-0 overflow-clip">
      <div ref={head} className="absolute inset-0 will-change-transform">
        <div className="absolute inset-y-0 left-0 flex -translate-x-1/2 flex-col items-center text-foreground drop-shadow-xs">
          <svg
            data-grip=""
            viewBox="0 0 10 12"
            className="pointer-events-auto h-3 w-2.5 shrink-0 cursor-ew-resize fill-current"
          >
            <path d="M2 0H8A2 2 0 0 1 10 2V5.5L6 10V12H4V10L0 5.5V2A2 2 0 0 1 2 0Z" />
          </svg>
          <div className="w-0.5 flex-1 bg-current" />
        </div>
      </div>
    </div>
  );
}
