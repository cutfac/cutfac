import { Option } from "effect";

import { clipSpan } from "../../../src/core/clipSlice.ts";
import {
  secondsAt,
  timeline,
  type Composition,
  type TimelineFrame,
} from "../../../src/core/composition.ts";
import type { MediaVersion } from "../../../src/core/historySchema.ts";
import type { Feedback } from "../../../src/core/schema.ts";
import type { Concept, Shot } from "../../../src/core/storyboard.ts";
import { frameInFilm, playsWhole } from "../../../src/core/styleFrameCheck.ts";

const CONTINUES = 1e-6;

export interface Production {
  readonly feedback: Feedback;
  readonly plan: Concept;
}

/** The production request whose storyboard made this film: the newest matching one, preferring the one that made the film. */
export function productionFor(
  feedback: readonly Feedback[],
  historyVersions: readonly MediaVersion[],
  film: Composition,
): Option.Option<Production> {
  const ids = new Set(timeline(film).map(({ scene }) => clipSpan(scene).id));

  const candidates = feedback.flatMap((entry): Production[] => {
    const creative = entry.creative;

    if (creative?.kind !== "produce" || creative.plan === undefined) return [];
    const plan = creative.plan;

    return plan.shots.some((shot) => shot.id !== undefined && ids.has(shot.id))
      ? [{ feedback: entry, plan }]
      : [];
  });

  const made = candidates.filter(({ feedback: entry }) =>
    historyVersions.some(
      (version) => version.feedbackId === entry.id && version.media === film.output,
    ),
  );

  return Option.fromUndefinedOr(made.at(-1) ?? candidates.at(-1));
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
  readonly id: string;
  from: TimelineFrame;
  until: TimelineFrame;
  clipUntil: number;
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

    if (
      last !== undefined &&
      last.id === clip.id &&
      Math.abs(clip.from - last.clipUntil) <= CONTINUES
    ) {
      last.until = until;
      last.clipUntil = clip.until;
    } else runs.push({ id: clip.id, from, until, clipUntil: clip.until });
  }

  const segments = runs.map((run): CutMapSegment => {
    const from = secondsAt(film.fps, run.from);
    const until = secondsAt(film.fps, run.until);
    const match = planned.get(run.id);

    if (match === undefined) return { kind: "extra", from, until };

    return playsWhole(film, run.id)
      ? { kind: "cut", from, until, number: match.number, shot: match.shot }
      : { kind: "changed", from, until, number: match.number, shot: match.shot };
  });

  const present = new Set(runs.map((run) => run.id));

  const missing = plan.shots.flatMap((shot, index): MissingCut[] =>
    shot.id !== undefined && present.has(shot.id) ? [] : [{ number: index + 1, shot }],
  );

  return { segments, missing };
}

/** Seconds into the film where a planned frame of `shotId` plays. */
export function frameTime(film: Composition, shotId: string, frame: number): Option.Option<number> {
  return Option.map(frameInFilm(film, shotId, frame), ({ seconds }) => seconds);
}
