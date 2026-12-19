import { Option } from "effect";

import { clipSpan } from "../../../src/core/clipSlice.ts";
import {
  secondsAt,
  timeline,
  type Composition,
  type TimelineFrame,
} from "../../../src/core/composition.ts";
import type { ClipSpan } from "../../../src/core/compositionTime.ts";
import {
  madeBy,
  type HistoryDoc,
  type HistoryEntry,
  type MediaVersion,
} from "../../../src/core/historySchema.ts";
import type { Feedback } from "../../../src/core/schema.ts";
import { shotsOf } from "../../../src/core/shotRef.ts";
import type { Concept, Shot } from "../../../src/core/storyboard.ts";
import { frameInFilm } from "../../../src/core/styleFrameCheck.ts";
import type { Target } from "./target.ts";

const CONTINUES = 1e-6;

function headOf(history: HistoryDoc, media: string): MediaVersion | undefined {
  const id = history.heads[media]?.version;

  return id === undefined ? undefined : history.versions.find((version) => version.id === id);
}

const continuesInSource = (before: ClipSpan, after: ClipSpan) =>
  before.id === after.id && Math.abs(after.from - before.until) <= CONTINUES;

export interface Production {
  readonly feedback: Feedback;
  readonly plan: Concept;
}

function madeByVersion(
  versions: ReadonlyArray<MediaVersion>,
  version: MediaVersion,
): MediaVersion | undefined {
  const made = madeBy(versions, version);

  return made.cause === "restore" ? undefined : made;
}

function revertedTo(
  versions: ReadonlyArray<MediaVersion>,
  media: string,
  version: MediaVersion,
): MediaVersion | undefined {
  const index = versions.findIndex((candidate) => candidate.id === version.id);
  const earlier = versions.slice(0, index < 0 ? 0 : index);

  const matching = (key: "revision" | "file") =>
    version[key] === undefined
      ? undefined
      : earlier.findLast(
          (candidate) => candidate.media === media && candidate[key] === version[key],
        );

  return matching("revision") ?? matching("file");
}

function beforeFirstVersion(
  versions: ReadonlyArray<MediaVersion>,
  media: string,
  feedbackId: string,
): MediaVersion | undefined {
  const first = versions.findIndex(
    (version) =>
      version.media === media && version.feedbackId === feedbackId && version.cause !== "restore",
  );

  if (first < 0) return undefined;

  return versions.slice(0, first).findLast((version) => version.media === media);
}

function lineageProduction(
  history: HistoryDoc,
  media: string,
  head: MediaVersion,
  candidates: ReadonlySet<string>,
): string | undefined {
  const versions = history.versions;
  const applied = history.entries.slice(0, history.cursor);

  const versionOf = (id: string | undefined) =>
    versions.find((version) => version.id === id && version.media === media);

  const seen = new Set<string>();

  let current: MediaVersion | undefined = head;

  while (current !== undefined && !seen.has(current.id)) {
    const { id, source }: MediaVersion = current;
    const made = madeByVersion(versions, current)?.feedbackId;

    if (made !== undefined && candidates.has(made)) return made;
    seen.add(id);

    const entry = applied.findLast(
      (candidate): candidate is Extract<HistoryEntry, { kind: "media" }> =>
        candidate.kind === "media" && candidate.media === media && candidate.to === id,
    );

    const restored: MediaVersion | undefined =
      current.cause === "restore"
        ? (revertedTo(versions, media, current) ??
          (current.feedbackId === undefined
            ? undefined
            : beforeFirstVersion(versions, media, current.feedbackId)))
        : versionOf(entry?.from);

    const parent: MediaVersion | undefined = versionOf(source) ?? restored;

    current = parent;
  }

  return undefined;
}

/**
 * The production whose storyboard made this film. Among productions covering the most of the
 * film's cuts, prefers the head's production or the nearest candidate ancestor on its version
 * lineage (through edits, edit requests and restores, past a restore-before's feedback and never
 * undone versions), then the newest that made a version of this media, then the newest. When
 * none covers a cut, prefers the same lineage, then the newest that made a version of it, whose
 * cuts then show as missing on this earlier film.
 */
export function productionFor(
  feedback: readonly Feedback[],
  history: HistoryDoc,
  film: Composition,
): Option.Option<Production> {
  const versions = history.versions;
  const ids = new Set(timeline(film).map(({ scene }) => clipSpan(scene).id));

  const candidates = feedback.flatMap((entry) => {
    const creative = entry.creative;

    if (creative?.kind !== "produce" || creative.plan === undefined) return [];
    const plan = creative.plan;

    const shotIds = new Set(plan.shots.flatMap((shot) => (shot.id === undefined ? [] : [shot.id])));

    const covered = [...ids].filter((id) => shotIds.has(id)).length;

    return [{ feedback: entry, plan, covered }];
  });

  if (candidates.length === 0) return Option.none();

  const madeFilm = (id: string) => {
    const undoneAt = versions.findLastIndex(
      (version) =>
        version.media === film.output && version.cause === "restore" && version.feedbackId === id,
    );

    return versions.some(
      (version, index) =>
        index > undoneAt &&
        version.media === film.output &&
        madeByVersion(versions, version)?.feedbackId === id,
    );
  };

  const head = headOf(history, film.output);

  const behindHead = (group: typeof candidates) => {
    if (head === undefined) return undefined;
    const groupIds = new Set(group.map(({ feedback: entry }) => entry.id));
    const made = lineageProduction(history, film.output, head, groupIds);

    return group.find(({ feedback: entry }) => entry.id === made);
  };

  const top = Math.max(...candidates.map(({ covered }) => covered));

  if (top > 0) {
    const best = candidates.filter(({ covered }) => covered === top);
    const madeBest = best.findLast(({ feedback: entry }) => madeFilm(entry.id));

    return Option.some(behindHead(best) ?? madeBest ?? best.at(-1)!);
  }

  const lineal = behindHead(candidates);

  if (lineal !== undefined) return Option.some(lineal);

  const made = candidates.filter(({ feedback: entry }) => madeFilm(entry.id));

  return Option.fromUndefinedOr(made.at(-1));
}

/** Whether `production` is the production whose plan made this film. */
export function madeByProduction(
  feedback: readonly Feedback[],
  history: HistoryDoc,
  film: Composition,
  production: string,
): boolean {
  return Option.match(productionFor(feedback, history, film), {
    onNone: () => false,
    onSome: (found) => found.feedback.id === production,
  });
}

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
