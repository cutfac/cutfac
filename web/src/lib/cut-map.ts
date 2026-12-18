import { Option } from "effect";

import { clipSpan } from "../../../src/core/clipSlice.ts";
import {
  secondsAt,
  timeline,
  type Composition,
  type TimelineFrame,
} from "../../../src/core/composition.ts";
import type { ClipSpan } from "../../../src/core/compositionTime.ts";
import { madeBy, type HistoryDoc, type MediaVersion } from "../../../src/core/historySchema.ts";
import type { Feedback } from "../../../src/core/schema.ts";
import type { Concept, Shot } from "../../../src/core/storyboard.ts";
import { frameInFilm } from "../../../src/core/styleFrameCheck.ts";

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

/**
 * The production whose storyboard made this film. Among productions covering the most of the
 * film's cuts, prefers the head's production, then the newest that made a version of this media,
 * then the newest. When none covers a cut, prefers the head's production, then the newest that
 * made a version of it, whose cuts then show as missing on this earlier film.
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

  const madeFilm = (id: string) =>
    versions.some(
      (version) => version.media === film.output && madeBy(versions, version).feedbackId === id,
    );

  const head = headOf(history, film.output);
  const headFeedbackId = head === undefined ? undefined : madeBy(versions, head).feedbackId;
  const top = Math.max(...candidates.map(({ covered }) => covered));

  if (top > 0) {
    const best = candidates.filter(({ covered }) => covered === top);
    const atHead = best.find(({ feedback: entry }) => entry.id === headFeedbackId);
    const madeBest = best.findLast(({ feedback: entry }) => madeFilm(entry.id));

    return Option.some(atHead ?? madeBest ?? best.at(-1)!);
  }

  const headProduction = candidates.find(({ feedback: entry }) => entry.id === headFeedbackId);

  if (headProduction !== undefined) return Option.some(headProduction);

  const made = candidates.filter(({ feedback: entry }) => madeFilm(entry.id));

  return Option.fromUndefinedOr(made.at(-1));
}

/** The span where `id` plays as one cut: all its pieces are adjacent in the film and continue in the source. */
export function continuousSpan(
  film: Composition,
  id: string,
): Option.Option<{ readonly from: TimelineFrame; readonly until: TimelineFrame }> {
  const matches = timeline(film).filter(({ scene }) => clipSpan(scene).id === id);
  const first = matches[0];

  if (first === undefined) return Option.none();

  for (let index = 1; index < matches.length; index++) {
    const previous = matches[index - 1]!;
    const current = matches[index]!;

    if (previous.until !== current.from) return Option.none();

    if (!continuesInSource(clipSpan(previous.scene), clipSpan(current.scene))) return Option.none();
  }

  return Option.some({ from: first.from, until: matches.at(-1)!.until });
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

interface Run {
  from: TimelineFrame;
  until: TimelineFrame;
  clip: ClipSpan;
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

  const runs: Run[] = [];

  for (const { scene, from, until } of timeline(film)) {
    const clip = clipSpan(scene);
    const last = runs.at(-1);

    if (last !== undefined && continuesInSource(last.clip, clip)) {
      last.until = until;
      last.clip = clip;
    } else runs.push({ from, until, clip });
  }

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

/** Seconds into the film where a planned frame of `shotId` plays. */
export function frameTime(film: Composition, shotId: string, frame: number): Option.Option<number> {
  return Option.map(frameInFilm(film, shotId, frame), ({ seconds }) => seconds);
}
