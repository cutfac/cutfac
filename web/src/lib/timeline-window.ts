import {
  secondsAt,
  timeline,
  type Composition,
  type FrameRange,
} from "../../../src/core/composition.ts";
import { clampUnit, snap, type Target } from "./target.ts";

export interface TimelineWindow {
  readonly start: number;
  readonly end: number;
}

export function reviewRanges(changes: readonly FrameRange[]) {
  const ranges: FrameRange[] = [];

  for (const change of changes) {
    const previous = ranges.at(-1);

    if (previous && previous.until >= change.from) {
      ranges[ranges.length - 1] = {
        from: previous.from,
        until: Math.max(previous.until, change.until),
      };
    } else ranges.push(change);
  }

  return ranges;
}

export function focusWindow(time: number, duration: number, target: Target) {
  const from = target.start ?? time;
  const until = target.end ?? from;
  const length = Math.min(duration, from === until ? 6 : Math.max(1.5, (until - from) * 1.5));
  const start = Math.max(0, Math.min(duration - length, (from + until - length) / 2));

  return { start, end: start + length };
}

export function cutTimes(film: Composition | undefined) {
  if (!film) return [];
  const edges = new Set<number>();

  for (const { scene, from, until } of timeline(film)) {
    edges.add(from);
    edges.add(until);

    for (const layer of scene.layers) {
      if (layer.kind !== "text" || layer.opacity === 0) continue;

      if (layer.from !== undefined) edges.add(from + layer.from);

      if (layer.until !== undefined) edges.add(from + layer.until);
    }
  }

  return [...edges].toSorted((a, b) => a - b).map((index) => secondsAt(film.fps, index));
}

export function timeOnTrack(
  view: TimelineWindow,
  x: number,
  width: number,
  fps: number,
  cuts: readonly number[],
) {
  const secondsPerPixel = (view.end - view.start) / width;
  const point = view.start + clampUnit(x / width) * (view.end - view.start);
  const tolerance = Math.min(secondsPerPixel * 3, 0.15);
  let nearest = point;
  let distance = tolerance;

  for (const edge of cuts) {
    if (edge > point + distance) break;

    if (Math.abs(edge - point) < distance) {
      nearest = edge;
      distance = Math.abs(edge - point);
    }
  }

  return Math.min(view.end, Math.max(view.start, snap(nearest, fps)));
}
