import { Option, Schema } from "effect";

import {
  Concept,
  Shot,
  type StorySelection,
  type StoryboardEdit,
} from "../../../src/core/storyboard.ts";
import type { Messages } from "../i18n/index.ts";

export type { Concept, Shot, StoryboardEdit };

export type StoryTarget = typeof StorySelection.Type;

/** Selected in-cut figures stay only while their one cut still holds them. */
function keepFigures(shots: readonly Shot[], target: StoryTarget): StoryTarget {
  const { figures, ...rest } = target;

  if (figures === undefined) return target;
  const [number, ...others] = rest.selected;
  const shot = others.length === 0 ? shots[number - 1] : undefined;
  const present = new Set(shot?.figures?.map((figure) => figure.id));
  const [first, ...more] = figures.filter((id) => present.has(id));

  if (first === undefined) return rest;

  return more.length + 1 === figures.length ? target : { ...rest, figures: [first, ...more] };
}

export function followShots(
  shots: readonly Shot[],
  target: StoryTarget,
): Option.Option<StoryTarget> {
  return Option.map(matchShots(shots, target), (matched) => keepFigures(shots, matched));
}

function matchShots(shots: readonly Shot[], target: StoryTarget): Option.Option<StoryTarget> {
  const ids = target.shotIds;

  if (!ids) {
    if (target.selected.some((n) => !shots[n - 1])) return Option.none();
    const shotIds = target.selected.map((n) => shots[n - 1]?.id);

    return Option.some(shotIds.every((id): id is string => !!id) ? { ...target, shotIds } : target);
  }

  if (ids.length !== target.selected.length) return Option.none();

  if (ids.every((id, i) => shots[target.selected[i]! - 1]?.id === id)) return Option.some(target);

  const positions = ids
    .map((id) => shots.findIndex((shot) => shot.id === id) + 1)
    .toSorted((a, b) => a - b);

  const [first, ...rest] = positions;

  if (!first) return Option.none();

  return Option.some({
    ...target,
    selected: [first, ...rest],
    shotIds: positions.map((n) => shots[n - 1]!.id!),
  });
}

export function shotNumbers(selected: StoryTarget["selected"]) {
  const labels: string[] = [];
  let start = selected[0];
  let end = start;

  for (const number of selected.slice(1)) {
    if (number !== end + 1) {
      labels.push(start === end ? String(start) : start + "–" + end);
      start = number;
    }

    end = number;
  }

  labels.push(start === end ? String(start) : start + "–" + end);

  return labels.join(", ");
}

export interface StoryPick {
  id: string;
  index: number;
  selected?: readonly number[];
  version?: string;
  /** The page shown until this request leads the page. */
  back?: { id: string; index: number; version?: string };
  /** Set by the canvas rather than the user: it holds the page an implicit pick showed, and still counts as implicit. */
  pinned?: true;
}

export const validPlan = Schema.is(Concept);

export function timeline(shots: readonly Shot[]) {
  let end = 0;

  return shots.map((shot, i) => {
    const start = end;
    end = Math.round((start + shot.seconds) * 1000) / 1000;

    return { start, end, shot, number: i + 1 };
  });
}

export type Beat = ReturnType<typeof timeline>[number];

const sameShot = Schema.toEquivalence(Shot);

export function compareShots(before: readonly Shot[], after: readonly Shot[]) {
  const left = timeline(before);
  const right = timeline(after);
  const ids = new Set(before.map((s) => s.id));
  const shared = after.some((s) => s.id && ids.has(s.id));
  const key = (b: Beat) => (shared && b.shot.id ? b.shot.id : b.number);
  const byId = (beats: Beat[]) => new Map(beats.map((b) => [key(b), b]));
  const original = byId(left);
  const next = byId(right);
  const rows = right.map(key);
  const common = left.filter((b) => next.has(key(b))).map(key);
  let index = 0;

  for (const beat of left) {
    if (!next.has(key(beat))) rows.splice(beat.number - 1, 0, key(beat));
  }

  return rows.map((id) => {
    const a = original.get(id);
    const b = next.get(id);
    const changed = !a || !b || id !== common[index++] || !sameShot(a.shot, b.shot);

    return { id, left: a, right: b, changed };
  });
}

export function productionRequest(plan: Concept, t: Messages["story"]) {
  return [
    t.make,
    plan.title,
    plan.why,
    ...timeline(plan.shots).map(
      ({ start, end, shot }) =>
        `[${start}–${end}s] ${shot.visual}\n${t.line} · ${shot.line.trim() || t.silent}\n${t.purpose} · ${shot.purpose}`,
    ),
  ].join("\n\n");
}
