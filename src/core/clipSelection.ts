import { Option } from "effect";

import { focusLayer, followLayer } from "./clipRegions.ts";
import { clipSpan } from "./clipSlice.ts";
import {
  frameAt,
  frameUntil,
  secondsAt,
  timeline,
  totalFrames,
  type Composition,
  type FrameRange,
  type Shot,
} from "./composition.ts";
import type { ClipSpan, SelectionAnchor } from "./compositionTime.ts";
import type { Region } from "./schema.ts";

const EPSILON = 1e-7;

export interface TimedSelection {
  readonly start?: number | undefined;
  readonly end?: number | undefined;
  readonly region?: ({ readonly at: number } & Partial<Region>) | undefined;
}

/** The global frames [from, until) a selection covers in `film`; none when it starts past the end. */
export function selectionFrames(
  film: Composition,
  target: TimedSelection,
): Option.Option<FrameRange> {
  const at = target.start ?? target.region?.at;

  if (at === undefined) return Option.none();
  const { fps } = film;
  const from = frameAt(fps, at);
  const frames = totalFrames(film);

  if (from >= frames) return Option.none();

  const until =
    target.end === undefined
      ? from + 1
      : Math.min(frames, Math.max(from + 1, frameUntil(fps, target.end)));

  return Option.some({ from, until });
}

export function anchorSelection(
  film: Composition,
  target: TimedSelection,
): Option.Option<SelectionAnchor> {
  const range = selectionFrames(film, target);

  if (Option.isNone(range)) return Option.none();
  const { fps } = film;
  const { from, until } = range.value;
  const frames = totalFrames(film);

  const mark =
    target.region !== undefined ? Math.min(frames - 1, frameAt(fps, target.region.at)) : undefined;

  const spans: ClipSpan[] = [];
  let box: ClipSpan | undefined;

  for (const shot of timeline(film)) {
    if (mark !== undefined && shot.from <= mark && mark < shot.until)
      box = clipSpan(shot.scene, mark - shot.from, mark - shot.from + 1);

    if (from < shot.until && shot.from < until)
      spans.push(
        clipSpan(
          shot.scene,
          Math.max(0, from - shot.from),
          Math.min(shot.scene.frames, until - shot.from),
        ),
      );
  }

  const [first, ...rest] = spans;

  const layer =
    mark !== undefined && target.region !== undefined
      ? focusLayer(film, target.region, mark)
      : Option.none();

  return first !== undefined
    ? Option.some({
        fps,
        spans: [first, ...rest],
        ...(box !== undefined && { mark: box }),
        ...(Option.isSome(layer) && { layer: layer.value }),
      })
    : Option.none();
}

function locate(shots: readonly Shot[], spans: readonly ClipSpan[]): Option.Option<FrameRange> {
  let start: number | undefined;
  let end: number | undefined;

  for (const span of spans) {
    let cursor = span.from;

    for (const shot of shots) {
      const clip = clipSpan(shot.scene);

      if (clip.id !== span.id) continue;
      const from = Math.max(span.from, clip.from);
      const until = Math.min(span.until, clip.until);

      if (until - from < EPSILON) continue;

      const at = (point: number) =>
        shot.from + ((point - clip.from) * shot.scene.frames) / (clip.until - clip.from);

      const next = at(from);

      if (
        Math.abs(cursor - from) > EPSILON ||
        (end !== undefined && Math.abs(end - next) > EPSILON)
      )
        return Option.none();
      start ??= next;
      cursor = until;
      end = at(until);
    }

    if (Math.abs(cursor - span.until) > EPSILON) return Option.none();
  }

  if (start === undefined || end === undefined) return Option.none();

  return Option.some({ from: Math.floor(start + EPSILON), until: Math.ceil(end - EPSILON) });
}

export function positionAfter(before: Composition, after: Composition, time: number): number {
  if (before === after || before.output !== after.output) return time;
  const frame = frameAt(before.fps, time);
  const prior = timeline(before).find((s) => frame < s.until);

  if (prior === undefined) return time;
  const origin = clipSpan(prior.scene);
  const local = Math.max(frame, (time * before.fps.num) / before.fps.den) - prior.from;
  const point = origin.from + (local * (origin.until - origin.from)) / prior.scene.frames;
  let closest = Infinity;
  let position = time;

  for (const shot of timeline(after)) {
    const clip = clipSpan(shot.scene);

    if (clip.id !== origin.id) continue;

    if (point >= clip.from - EPSILON && point < clip.until - EPSILON) {
      const fraction = Math.max(0, point - clip.from) / (clip.until - clip.from);
      const next = secondsAt(after.fps, shot.from + fraction * shot.scene.frames);

      return Math.abs(next - time) < EPSILON ? time : next;
    }

    const distance = Math.max(clip.from - point, point - clip.until);

    if (distance < closest) {
      position = secondsAt(after.fps, point < clip.from ? shot.from : shot.until);
      closest = distance;
    }
  }

  return position;
}

export function resolveAnchor(film: Composition, anchor: SelectionAnchor) {
  const { fps } = film;

  if (fps.num * anchor.fps.den !== anchor.fps.num * fps.den) return Option.none();
  const shots = timeline(film);
  const range = locate(shots, anchor.spans);

  if (Option.isNone(range)) return Option.none();
  const mark = anchor.mark !== undefined ? locate(shots, [anchor.mark]) : undefined;

  if (mark !== undefined && Option.isNone(mark)) return Option.none();

  const frame = mark?.value.from;

  const region =
    anchor.layer !== undefined && frame !== undefined
      ? followLayer(film, anchor.layer, frame)
      : undefined;

  if (region !== undefined && Option.isNone(region)) return Option.none();

  return Option.some({
    range: range.value,
    mark: frame,
    ...(region !== undefined && { region: region.value }),
  });
}
