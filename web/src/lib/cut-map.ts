import { Option } from "effect";

import { clipSpan } from "../../../src/core/clipSlice.ts";
import {
  secondsAt,
  timeline,
  type Composition,
  type TimelineFrame,
} from "../../../src/core/composition.ts";
import type { ClipSpan } from "../../../src/core/compositionTime.ts";
import { shotsOf } from "../../../src/core/shotRef.ts";
import type { Concept, Shot } from "../../../src/core/storyboard.ts";
import { frameInFilm } from "../../../src/core/styleFrameCheck.ts";
import type { Target } from "./target.ts";

const CONTINUES = 1e-6;

const continuesInSource = (before: ClipSpan, after: ClipSpan) =>
  before.id === after.id && Math.abs(after.from - before.until) <= CONTINUES;

export interface CutSegment {
  readonly kind: "cut";
  readonly from: number;
  readonly until: number;
  readonly number: number;
  readonly shot: Shot;
}

export interface ChangedSegment {
  readonly kind: "changed";
  readonly from: number;
  readonly until: number;
  readonly number: number;
  readonly shot: Shot;
}

export interface ExtraSegment {
  readonly kind: "extra";
  readonly from: number;
  readonly until: number;
}

export type CutMapSegment = CutSegment | ChangedSegment | ExtraSegment;

export interface MissingCut {
  readonly number: number;
  readonly shot: Shot;
}

export interface CutMap {
  readonly segments: readonly CutMapSegment[];
  readonly missing: readonly MissingCut[];
}

export interface CutPiece {
  readonly index: number;
  readonly count: number;
}

export interface ShotNumber {
  readonly shot: string;
  readonly number: number;
}

export interface CutRange {
  readonly start: number;
  readonly end: number;
  readonly first: ShotNumber;
  readonly rest?: readonly ShotNumber[];
}

/** Which piece of a split changed cut `index` is among its shot's changed segments in film order. */
export function pieceOf(segments: readonly CutMapSegment[], index: number): CutPiece | undefined {
  const segment = segments[index];

  if (segment?.kind !== "changed" || segment.shot.id === undefined) return undefined;

  const id = segment.shot.id;
  const same = (entry: CutMapSegment) => entry.kind === "changed" && entry.shot.id === id;

  return {
    index: segments.slice(0, index).filter(same).length + 1,
    count: segments.filter(same).length,
  };
}

/** The span and distinct cuts between segment indexes `a` and `b`, in film order. */
export function cutsBetween(
  segments: readonly CutMapSegment[],
  a: number,
  b: number,
): CutRange | undefined {
  const from = Math.min(a, b);
  const until = Math.max(a, b);
  const firstSegment = segments[from];
  const lastSegment = segments[until];

  if (
    firstSegment === undefined ||
    firstSegment.kind === "extra" ||
    lastSegment === undefined ||
    lastSegment.kind === "extra"
  )
    return undefined;

  const seen = new Set<string>();
  const cuts: ShotNumber[] = [];

  for (let index = from; index <= until; index++) {
    const segment = segments[index];

    if (segment === undefined || segment.kind === "extra" || segment.shot.id === undefined)
      continue;

    if (seen.has(segment.shot.id)) continue;
    seen.add(segment.shot.id);
    cuts.push({ shot: segment.shot.id, number: segment.number });
  }

  const first = cuts[0];

  if (first === undefined) return undefined;

  const rest = cuts.slice(1);

  const range = {
    start: firstSegment.from,
    end: lastSegment.until,
    first,
  };

  return rest.length === 0 ? range : { ...range, rest };
}

export interface CutAnchor {
  readonly production: string;
  readonly shot: string;
  readonly from: number;
  readonly until: number;
}

function anchorAt(
  segments: readonly CutMapSegment[],
  anchor: CutAnchor | undefined,
): number | undefined {
  if (anchor === undefined) return undefined;

  const index = segments.findIndex(
    (segment) =>
      segment.kind !== "extra" &&
      segment.shot.id === anchor.shot &&
      segment.from === anchor.from &&
      segment.until === anchor.until,
  );

  return index < 0 ? undefined : index;
}

/**
 * Shift-click anchor for a selection restored without the strip's local anchor (after a remount or
 * returning from the canvas): the first selected cut's segment, so shift-click extends from there.
 */
export function anchorOf(
  segments: readonly CutMapSegment[],
  target: Target,
  production: string,
): CutAnchor | undefined {
  const cut = target.cut;

  if (
    cut === undefined ||
    target.lost === true ||
    cut.production !== production ||
    target.start !== cut.start ||
    target.end !== cut.end
  )
    return undefined;

  const shots = new Set(shotsOf(cut).map((entry) => entry.shot));

  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];

    if (
      segment === undefined ||
      segment.kind === "extra" ||
      segment.shot.id === undefined ||
      !shots.has(segment.shot.id) ||
      segment.from < cut.start ||
      segment.until > cut.end
    )
      continue;

    if (cut.piece !== undefined) {
      const piece = pieceOf(segments, index);

      if (
        segment.shot.id !== cut.shot ||
        piece === undefined ||
        piece.index !== cut.piece.index ||
        piece.count !== cut.piece.count
      )
        continue;
    }

    return { production, shot: segment.shot.id, from: segment.from, until: segment.until };
  }

  return undefined;
}

/** Whether a shift-click still extends the selection the anchor made. */
export function canExtend(
  segments: readonly CutMapSegment[],
  anchor: CutAnchor | undefined,
  target: Target,
): boolean {
  const index = anchorAt(segments, anchor);
  const cut = target.cut;

  if (anchor === undefined || index === undefined || cut === undefined) return false;

  if (cut.production !== anchor.production) return false;

  if (target.start !== cut.start || target.end !== cut.end) return false;

  const segment = segments[index];

  if (segment === undefined || segment.kind === "extra") return false;

  if (segment.from < cut.start || segment.until > cut.end) return false;

  return cut.piece === undefined
    ? shotsOf(cut).some((entry) => entry.shot === segment.shot.id)
    : segment.shot.id === cut.shot;
}

/** The range a shift-click selects from `anchor` to `clicked`, or none when the click stays plain. */
export function extendRange(
  segments: readonly CutMapSegment[],
  anchor: CutAnchor | undefined,
  clicked: number,
  target: Target,
): CutRange | undefined {
  const from = anchorAt(segments, anchor);

  if (from === undefined || from === clicked || !canExtend(segments, anchor, target)) {
    return undefined;
  }

  const range = cutsBetween(segments, from, clicked);

  return range === undefined || range.rest === undefined ? undefined : range;
}

interface Run {
  from: TimelineFrame;
  until: TimelineFrame;
  clip: ClipSpan;
}

function filmRuns(film: Composition): Run[] {
  const runs: Run[] = [];

  for (const { scene, from, until } of timeline(film)) {
    const clip = clipSpan(scene);
    const last = runs.at(-1);

    if (last !== undefined && continuesInSource(last.clip, clip)) {
      last.until = until;
      last.clip = clip;
    } else runs.push({ from, until, clip });
  }

  return runs;
}

/**
 * Where each storyboard cut lands in the film. A cut that plays as one contiguous run is a cut;
 * a cut broken across the film is changed, one segment per run; unplanned footage is extra.
 */
export function cutMap(film: Composition, plan: Concept): CutMap {
  const planned = new Map<string, { number: number; shot: Shot }>();

  plan.shots.forEach((shot, index) => {
    if (shot.id !== undefined && !planned.has(shot.id))
      planned.set(shot.id, { number: index + 1, shot });
  });

  const runs = filmRuns(film);
  const occurrences = new Map<string, number>();

  for (const run of runs) {
    occurrences.set(run.clip.id, (occurrences.get(run.clip.id) ?? 0) + 1);
  }

  const segments = runs.map((run): CutMapSegment => {
    const from = secondsAt(film.fps, run.from);
    const until = secondsAt(film.fps, run.until);
    const match = planned.get(run.clip.id);

    if (match === undefined) return { kind: "extra", from, until };

    return occurrences.get(run.clip.id) === 1
      ? { kind: "cut", from, until, number: match.number, shot: match.shot }
      : { kind: "changed", from, until, number: match.number, shot: match.shot };
  });

  const present = new Set(runs.map((run) => run.clip.id));

  const missing = plan.shots.flatMap((shot, index): MissingCut[] =>
    shot.id !== undefined && present.has(shot.id) ? [] : [{ number: index + 1, shot }],
  );

  return { segments, missing };
}

export interface CutPiecePlace {
  readonly index: number;
  readonly count: number;
  readonly start: number;
  readonly end: number;
}

export interface CutPlace {
  readonly start: number;
  readonly end: number;
}

export type CutPlaces =
  | { readonly kind: "none" }
  | ({ readonly kind: "one" } & CutPlace)
  | { readonly kind: "pieces"; readonly pieces: readonly CutPiecePlace[] };

/** Where a cut plays in the film: one continuous span, several pieces in film order, or nowhere. */
export function cutPlaces(film: Composition, shotId: string): CutPlaces {
  const runs = filmRuns(film).filter((run) => run.clip.id === shotId);
  const first = runs[0];

  if (first === undefined) return { kind: "none" };

  const span = (run: Run) => ({
    start: secondsAt(film.fps, run.from),
    end: secondsAt(film.fps, run.until),
  });

  if (runs.length === 1) return { kind: "one", ...span(first) };

  return {
    kind: "pieces",
    pieces: runs.map((run, index) => ({
      index: index + 1,
      count: runs.length,
      ...span(run),
    })),
  };
}

/** Seconds into the film where a planned frame of `shotId` plays. */
export function frameTime(film: Composition, shotId: string, frame: number): Option.Option<number> {
  return Option.map(frameInFilm(film, shotId, frame), ({ seconds }) => seconds);
}
