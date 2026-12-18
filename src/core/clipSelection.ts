import { Option } from "effect";

import {
  frameAt,
  frameUntil,
  timeline,
  totalFrames,
  type Composition,
  type FrameRange,
  type Scene,
  type Shot,
} from "./composition.ts";
import type { ClipSpan, SelectionAnchor } from "./compositionTime.ts";

const EPSILON = 1e-7;

export function clipSpan(scene: Scene, from = 0, until = scene.frames): ClipSpan {
  const source = scene.clip ?? { id: scene.id, from: 0, until: scene.frames };
  const at = (frame: number) => source.from + (frame * (source.until - source.from)) / scene.frames;

  return { id: source.id, from: at(from), until: at(until) };
}

export interface TimedSelection {
  readonly start?: number | undefined;
  readonly end?: number | undefined;
  readonly region?: { readonly at: number } | undefined;
}

export function anchorSelection(
  film: Composition,
  target: TimedSelection,
): Option.Option<SelectionAnchor> {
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

  return first !== undefined
    ? Option.some({ fps, spans: [first, ...rest], ...(box !== undefined && { mark: box }) })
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

export function resolveAnchor(film: Composition, anchor: SelectionAnchor) {
  const { fps } = film;

  if (fps.num * anchor.fps.den !== anchor.fps.num * fps.den) return Option.none();
  const shots = timeline(film);
  const range = locate(shots, anchor.spans);

  if (Option.isNone(range)) return Option.none();
  const mark = anchor.mark !== undefined ? locate(shots, [anchor.mark]) : undefined;

  if (mark !== undefined && Option.isNone(mark)) return Option.none();

  return Option.some({ range: range.value, mark: mark?.value.from });
}
