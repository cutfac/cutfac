import { Option } from "effect";

import { clipSpan } from "./clipSlice.ts";
import { secondsAt, timeline, type Composition, type Scene } from "./composition.ts";
import type { Shot } from "./storyboard.ts";
import type { LayerCheck, ShotCheck } from "./styleCheckSchema.ts";
import type { StyleFrame } from "./styleFrame.ts";
import {
  clamp,
  coincidingPairs,
  layerVerdict,
  prepareShot,
  resolveLayer,
  scaledPlanned,
  scanApart,
  sceneOf,
  type ApartFinding,
  type SceneContext,
  type ShotContext,
} from "./styleFrameLayers.ts";

export type FramedShot = { readonly id: string; readonly frame: StyleFrame } & Partial<Shot>;

type Issue = LayerCheck["issues"][number];

export interface FramePlacement {
  readonly scene: Scene;
  readonly local: number;
  readonly timeline: number;
  readonly seconds: number;
}

export interface PlannedRange {
  readonly from: number;
  readonly until: number;
}

const SOURCE_EPSILON = 1e-6;

export function shotFrameRanges(film: Composition, shotId: string): PlannedRange[] {
  return timeline(film)
    .filter((entry) => clipSpan(entry.scene).id === shotId)
    .map((entry) => clipSpan(entry.scene))
    .filter((span) => span.until > span.from)
    .map((span) => ({ from: span.from, until: span.until }))
    .toSorted((a, b) => a.from - b.from || a.until - b.until);
}

export function playsWhole(film: Composition, shotId: string): boolean {
  const matches = timeline(film).filter((entry) => clipSpan(entry.scene).id === shotId);

  if (matches.length === 0) return false;

  return matches.every((entry, index) => {
    if (index === 0) return true;

    const previous = matches[index - 1];

    if (previous === undefined) return false;

    const before = clipSpan(previous.scene);
    const after = clipSpan(entry.scene);

    return previous.until === entry.from && Math.abs(before.until - after.from) <= SOURCE_EPSILON;
  });
}

function nearestPresentFrame(
  film: Composition,
  shotId: string,
  frame: number,
): Option.Option<number> {
  const wanted = Math.round(frame);
  let best: { readonly frame: number; readonly distance: number } | undefined;

  for (const range of shotFrameRanges(film, shotId)) {
    const candidate = clamp(wanted, range.from, range.until - 1);
    const distance = Math.abs(candidate - wanted);

    if (best === undefined || distance < best.distance) best = { frame: candidate, distance };
  }

  return best === undefined ? Option.none() : Option.some(best.frame);
}

export function frameInFilm(
  film: Composition,
  shotId: string,
  frame: number,
): Option.Option<FramePlacement> {
  for (const shot of timeline(film)) {
    const clip = clipSpan(shot.scene);

    if (clip.id !== shotId || clip.until <= clip.from) continue;

    if (frame < clip.from || frame >= clip.until) continue;

    const local = clamp(
      Math.round(((frame - clip.from) * shot.scene.frames) / (clip.until - clip.from)),
      0,
      shot.scene.frames - 1,
    );

    const at = shot.from + local;

    return Option.some({
      scene: shot.scene,
      local,
      timeline: at,
      seconds: secondsAt(film.fps, at),
    });
  }

  return Option.none();
}

function unfilmedChecks(
  frame: StyleFrame,
  film: Pick<Composition, "width" | "height">,
): LayerCheck[] {
  return frame.layers.map((layer) => ({
    layer: layer.id,
    planned: scaledPlanned(film, frame, layer),
    issues: ["missing"],
  }));
}

interface EvaluatedShot {
  readonly check: ShotCheck;
  readonly break?: ApartFinding;
}

function evaluateShot(
  film: Composition,
  shot: FramedShot,
  number: number,
  frame: number,
  by: ShotCheck["by"],
  context: ShotContext,
  findings: readonly ApartFinding[],
  exact?: FramePlacement,
): EvaluatedShot {
  const present =
    exact === undefined ? nearestPresentFrame(film, shot.id, frame) : Option.some(frame);

  if (Option.isNone(present)) {
    const checks = unfilmedChecks(shot.frame, film);

    return {
      check: {
        shot: shot.id,
        number,
        frame,
        by,
        state: "changed",
        layers: checks,
      },
    };
  }

  const checkedFrame = present.value;

  const placed =
    exact === undefined ? frameInFilm(film, shot.id, checkedFrame) : Option.some(exact);

  if (Option.isNone(placed)) {
    const checks = unfilmedChecks(shot.frame, film);

    return {
      check: {
        shot: shot.id,
        number,
        frame: checkedFrame,
        by,
        state: "changed",
        layers: checks,
      },
    };
  }

  const { scene, local, seconds } = placed.value;
  const sceneContext = sceneOf(context, scene);

  const resolved = shot.frame.layers.map((_, index) =>
    resolveLayer(film, context.style, sceneContext, index, local),
  );

  const verdicts = resolved.map((entry) => layerVerdict(film, entry));
  const issues: Issue[][] = verdicts.map((verdict) => [...verdict.issues]);
  const partners: Array<Set<number>> = shot.frame.layers.map(() => new Set<number>());
  const sites: Array<ApartSite | undefined> = shot.frame.layers.map(() => undefined);
  let firstBreak: ApartFinding | undefined;

  const markApart = (finding: ApartFinding) => {
    for (const index of [finding.a, finding.b]) {
      const list = issues[index];

      if (list !== undefined && !list.includes("apart")) list.push("apart");
      partners[index]?.add(index === finding.a ? finding.b : finding.a);

      const current = sites[index];

      if (current === undefined || finding.timeline < current.timeline) sites[index] = finding;
    }

    if (firstBreak === undefined || finding.timeline < firstBreak.timeline) firstBreak = finding;
  };

  for (const finding of findings) markApart(finding);

  const layers: LayerCheck[] = shot.frame.layers.map((layer, index) => {
    const entry = resolved[index];
    const planned = entry?.planned ?? scaledPlanned(film, shot.frame, layer);
    const actual = verdicts[index]?.actual;
    const site = sites[index];

    const partnerIds = [...(partners[index] ?? new Set<number>())]
      .toSorted((x, y) => x - y)
      .flatMap((partner) => {
        const id = shot.frame.layers[partner]?.id;

        return id === undefined ? [] : [id];
      });

    return {
      layer: layer.id,
      planned,
      ...(actual !== undefined && { actual }),
      issues: issues[index] ?? ["missing"],
      ...(partnerIds.length > 0 && { apartFrom: partnerIds }),
      ...(site !== undefined && { apartAt: { frame: site.frame, time: site.time } }),
    };
  });

  const changed = !playsWhole(film, shot.id);

  const state: ShotCheck["state"] = changed
    ? "changed"
    : layers.some((layer) => layer.issues.length > 0)
      ? "differs"
      : "matches";

  return {
    check: {
      shot: shot.id,
      number,
      frame: checkedFrame,
      by,
      time: seconds,
      state,
      layers,
    },
    ...(firstBreak !== undefined && { break: firstBreak }),
  };
}

export function checkShot(
  film: Composition,
  shot: FramedShot,
  number: number,
  frame: number,
  by: ShotCheck["by"],
): ShotCheck {
  const context = prepareShot(film, shot.frame);
  const pairs = coincidingPairs(context.style);
  const findings = scanApart(film, context, shot.id, pairs);
  const first = evaluateShot(film, shot, number, frame, by, context, findings);
  const at = first.break;

  if (by !== "auto" || at === undefined) return first.check;

  if (at.frame === first.check.frame && at.time === first.check.time) return first.check;

  const exact: FramePlacement = {
    scene: at.scene,
    local: at.local,
    timeline: at.timeline,
    seconds: secondsAt(film.fps, at.timeline),
  };

  return evaluateShot(film, shot, number, at.frame, by, context, findings, exact).check;
}

const MAX_SCAN = 900;

interface ApartSite {
  readonly timeline: number;
  readonly frame: number;
  readonly time: number;
}

interface FrameScore {
  readonly absent: number;
  readonly hidden: number;
  readonly geometry: number;
}

function compareScores(a: FrameScore, b: FrameScore) {
  if (a.absent !== b.absent) return a.absent - b.absent;

  if (a.hidden !== b.hidden) return a.hidden - b.hidden;

  return a.geometry - b.geometry;
}

function continuousSpans(film: Composition, shotId: string) {
  const merged: Array<{ from: number; until: number }> = [];

  for (const span of shotFrameRanges(film, shotId)) {
    const last = merged.at(-1);

    if (last !== undefined && span.from <= last.until)
      last.until = Math.max(last.until, span.until);
    else merged.push({ from: span.from, until: span.until });
  }

  return merged;
}

function plannedFrames(film: Composition, shotId: string): number[] {
  const spans = shotFrameRanges(film, shotId);
  const total = spans.reduce((count, span) => count + (span.until - span.from), 0);

  if (total <= 0) return [];

  if (total <= MAX_SCAN) {
    const frames: number[] = [];

    for (const span of spans) {
      for (let frame = span.from; frame < span.until; frame++) frames.push(frame);
    }

    return [...new Set(frames)].toSorted((a, b) => a - b);
  }

  const sampled: number[] = [];

  for (let step = 0; step < MAX_SCAN; step++) {
    let offset = Math.floor((step * (total - 1)) / (MAX_SCAN - 1));

    for (const span of spans) {
      const length = span.until - span.from;

      if (offset < length) {
        sampled.push(span.from + offset);
        break;
      }

      offset -= length;
    }
  }

  return [...new Set(sampled)].toSorted((a, b) => a - b);
}

function scoreAt(
  film: Composition,
  context: ShotContext,
  scene: SceneContext,
  local: number,
): FrameScore {
  let absent = 0;
  let hidden = 0;
  let geometry = 0;

  for (const layer of context.style.layers) {
    const resolved = resolveLayer(film, context.style, scene, layer.index, local);

    if (resolved.instances.length === 0) {
      if (resolved.matched) hidden++;
      else absent++;
      continue;
    }

    if (resolved.instances.some((instance) => !instance.approved)) absent++;

    for (const instance of resolved.instances) {
      const actual = instance.actual;

      const center = Math.hypot(
        (actual.x - resolved.planned.x) / film.width,
        (actual.y - resolved.planned.y) / film.height,
      );

      const size =
        Math.abs(actual.width - resolved.planned.width) / Math.max(1, resolved.planned.width) +
        Math.abs(actual.height - resolved.planned.height) / Math.max(1, resolved.planned.height);

      geometry += center + size;
    }
  }

  return { absent, hidden, geometry };
}

export function bestFrame(
  film: Composition,
  shotId: string,
  styleFrame: StyleFrame,
): Option.Option<number> {
  const context = prepareShot(film, styleFrame);
  const frames = plannedFrames(film, shotId);
  const spans = continuousSpans(film, shotId);
  let best: FrameScore | undefined;
  let run: { readonly start: number; readonly end: number; readonly span: number } | undefined;

  for (const [index, frame] of frames.entries()) {
    const placed = frameInFilm(film, shotId, frame);

    if (Option.isNone(placed)) continue;
    const scene = sceneOf(context, placed.value.scene);
    const score = scoreAt(film, context, scene, placed.value.local);
    const comparison = best === undefined ? -1 : compareScores(score, best);
    const span = spans.findIndex((range) => frame >= range.from && frame < range.until);

    if (comparison < 0) {
      best = score;
      run = { start: index, end: index, span };
    } else if (
      comparison === 0 &&
      run !== undefined &&
      index === run.end + 1 &&
      span === run.span
    ) {
      run = { start: run.start, end: index, span };
    }
  }

  if (run === undefined) return Option.none();

  const middle = frames[Math.floor((run.start + run.end) / 2)];

  return middle === undefined ? Option.none() : Option.some(middle);
}
