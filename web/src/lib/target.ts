import { Option, Schema } from "effect";

import { resolveAnchor } from "../../../src/core/clipSelection.ts";
import { secondsAt, type Composition } from "../../../src/core/composition.ts";
import type { SelectionAnchor } from "../../../src/core/compositionTime.ts";
import type { ShotRef } from "../../../src/core/shotRef.ts";
import type { FollowUp, Region } from "../api.ts";
import { formatEdge } from "./time.ts";

/** A storyboard cut selected on the film: its shot identity and the span it played in the film. */
export type CutTarget = ShotRef & { readonly start: number; readonly end: number };

/** What an edit request points at: a range (or a point) and optionally a box on one frame. */
export interface Target {
  readonly lost?: true;
  readonly start?: number;
  readonly end?: number;
  readonly region?: Region;
  readonly cut?: CutTarget;
}

/** A target still being assembled, before it is handed out read-only. */
type TargetDraft = { -readonly [Key in keyof Target]: Target[Key] };

export const NO_TARGET: Target = {};

export const snap = (seconds: number, fps = 100) => Math.round(Math.max(0, seconds) * fps) / fps;

export const clampUnit = (value: number) => Math.min(1, Math.max(0, value));

/** `0.25` → `"25%"`, for CSS positions. */
export const percent = (fraction: number) => `${fraction * 100}%`;

export const isEmptyTarget = (target: Target) =>
  target.start === undefined && target.end === undefined && target.region === undefined;

export const hasRange = (target: Target) => target.start !== undefined;

function describeParts(
  target: Target,
  cut: ShotRef | undefined,
  boxAt: (time: string) => string,
  cutAt?: ((cut: ShotRef) => string) | undefined,
): string {
  const parts: string[] = [];

  if (cut !== undefined && cutAt !== undefined) parts.push(cutAt(cut));

  if (target.start !== undefined) {
    parts.push(
      target.end === undefined
        ? formatEdge(target.start)
        : `${formatEdge(target.start)}–${formatEdge(target.end)}`,
    );
  }

  if (target.region !== undefined) parts.push(boxAt(formatEdge(target.region.at)));

  return parts.join(" · ");
}

/** `5번 컷 · 0:03.2–0:05.0 · box at 0:04.0`, with `boxAt` and `cutAt` wording the parts. */
export function describeTarget(
  target: Target,
  boxAt: (time: string) => string,
  cutAt?: (cut: ShotRef) => string,
): string {
  return describeParts(target, Option.getOrUndefined(cutRef(target)), boxAt, cutAt);
}

/** A sent request's description, with its stored `shot` naming the cut in front of the range. */
export function describeRequestTarget(
  target: Target,
  shot: ShotRef | undefined,
  boxAt: (time: string) => string,
  cutAt?: (cut: ShotRef) => string,
): string {
  return describeParts(target, shot, boxAt, cutAt);
}

/** A target from its parts, leaving out the ones that are not set. */
function targetFrom(
  start: number | undefined,
  end: number | undefined,
  region: Region | undefined,
  cut?: CutTarget | undefined,
) {
  const target: TargetDraft = {};

  if (start !== undefined) target.start = start;

  if (end !== undefined) target.end = end;

  if (region !== undefined) target.region = region;

  if (cut !== undefined) target.cut = cut;

  return target;
}

/** The selected cut, while the target still spans exactly what the cut spanned when picked. */
const sameCut = (target: Target) =>
  target.cut !== undefined && target.start === target.cut.start && target.end === target.cut.end
    ? target.cut
    : undefined;

/** The storyboard cut a request on this target names: none once the range moved off the cut. */
export const cutRef = (target: Target): Option.Option<ShotRef> =>
  Option.map(
    Option.fromUndefinedOr(sameCut(target)),
    ({ production, shot, number, rest, piece }) => {
      const base = { production, shot, number };

      if (rest !== undefined) return { ...base, rest };

      if (piece !== undefined) return { ...base, piece };

      return base;
    },
  );

export function withRange(target: Target, from: number, to?: number, fps?: number): Target {
  const a = snap(from, fps);
  const b = to === undefined ? undefined : snap(to, fps);

  if (b === undefined || b === a) return targetFrom(a, undefined, target.region);

  return targetFrom(Math.min(a, b), Math.max(a, b), target.region);
}

const timeEntry = Schema.decodeOption(
  Schema.String.check(
    Schema.isPattern(/^(?:\d{1,6}|(?:\d{1,4}|\d{1,2}:[0-5]?\d):[0-5]?\d)(?:\.\d{1,3})?$/),
  ),
);

const parseTime = (text: string) =>
  Option.map(timeEntry(text.trim()), (value) =>
    value.split(":").reduce((n, part) => n * 60 + Number(part), 0),
  );

export function enteredRange(
  start: string,
  end: string,
  duration: number,
  fps: number,
): Option.Option<{ start: number; end?: number }> {
  const a = parseTime(start);

  if (Option.isNone(a) || a.value > duration + 0.0005) return Option.none();
  const from = snap(a.value, fps);

  if (from >= duration) return Option.none();

  if (end.trim() === "") return Option.some({ start: from });
  const b = parseTime(end);

  if (Option.isNone(b) || b.value > duration + 0.0005) return Option.none();
  const until = Math.min(duration, snap(b.value, fps));

  return until > from ? Option.some({ start: from, end: until }) : Option.none();
}

/** The in point moves to `at`; an out point before it no longer makes a range. */
export function withStart(target: Target, at: number, fps?: number): Target {
  return target.end !== undefined && target.end > at
    ? withRange(target, at, target.end, fps)
    : withRange(target, at, undefined, fps);
}

/** The out point moves to `at`, starting the range at 0:00 when there is no in point yet. */
export const withEnd = (target: Target, at: number, fps?: number): Target =>
  withRange(target, target.start ?? 0, at, fps);

export const withoutRange = (target: Target): Target =>
  targetFrom(undefined, undefined, target.region);

/** Whether `at` falls outside the selected range, so a plain click there lets go of it. */
export function outsideRange(target: Target, at: number, fps?: number): boolean {
  if (target.start === undefined) return false;

  const time = snap(at, fps);

  return time < target.start || time > (target.end ?? target.start);
}

export const withRegion = (target: Target, region: Region | undefined): Target =>
  targetFrom(target.start, target.end, region, sameCut(target));

export const withoutRegion = (target: Target): Target =>
  targetFrom(target.start, target.end, undefined, sameCut(target));

/** Where a past request pointed. */
export function targetOf(feedback: FollowUp, film?: Composition): Target {
  const target = targetFrom(feedback.timecode, feedback.end, feedback.region);
  const anchor = feedback.context?.anchor;

  return anchor && film && (!feedback.media || feedback.media === film.output)
    ? projectTarget(target, film, anchor)
    : target;
}

export function projectTarget(target: Target, film: Composition, anchor: SelectionAnchor): Target {
  const result = resolveAnchor(film, anchor);

  if (Option.isNone(result)) return { lost: true };
  const { range, mark } = result.value;

  return targetFrom(
    target.start === undefined ? undefined : secondsAt(film.fps, range.from),
    target.end === undefined ? undefined : secondsAt(film.fps, range.until),
    target.region && mark !== undefined
      ? { ...target.region, ...result.value.region, at: secondsAt(film.fps, mark) }
      : undefined,
  );
}

/** Where to put the playhead to look at a target: its box's frame, else its start. */
export const anchorOf = (target: Target): number | undefined => target.region?.at ?? target.start;
