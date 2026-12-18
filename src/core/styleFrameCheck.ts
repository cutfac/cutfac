import { Option } from "effect";

import { clipSpan } from "./clipSlice.ts";
import {
  layerBounds,
  placement,
  secondsAt,
  timeline,
  type Composition,
  type Scene,
  type Visual,
} from "./composition.ts";
import type { Shot } from "./storyboard.ts";
import type { LayerCheck, ShotCheck } from "./styleCheckSchema.ts";
import type { StyleFrame } from "./styleFrame.ts";

export type FramedShot = { readonly id: string; readonly frame: StyleFrame } & Partial<Shot>;

type Box = LayerCheck["planned"];

type Issue = LayerCheck["issues"][number];

type StyleLayer = StyleFrame["layers"][number];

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

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, value));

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

const visibleAt = (layer: Visual, local: number, frames: number) =>
  (layer.from ?? 0) <= local && local < (layer.until ?? frames) && (layer.opacity ?? 1) !== 0;

function findLayer(scene: Scene, local: number, id: string): Visual | undefined {
  const matches = scene.layers.filter((layer) => layer.id === id || layer.originId === id);

  if (matches.length === 0) return undefined;

  return (
    matches.find((layer) => layer.id === id && visibleAt(layer, local, scene.frames)) ??
    matches.find((layer) => visibleAt(layer, local, scene.frames)) ??
    matches.find((layer) => layer.id === id) ??
    matches[0]
  );
}

function actualBox(film: Composition, scene: Scene, layer: Visual, local: number): Box {
  const bounds = layerBounds(layer, placement(layer, scene.frames), local, film.width);

  return {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2,
    width: bounds.width,
    height: bounds.height,
  };
}

const scaledPlanned = (
  film: Pick<Composition, "width" | "height">,
  frame: StyleFrame,
  layer: StyleLayer,
): Box => ({
  x: layer.x * (film.width / frame.width),
  y: layer.y * (film.height / frame.height),
  width: layer.width * (film.width / frame.width),
  height: layer.height * (film.height / frame.height),
});

interface ComparedLayer {
  readonly planned: Box;
  readonly actual?: Box;
  readonly found: boolean;
  readonly visible: boolean;
}

function compareLayers(
  film: Composition,
  frame: StyleFrame,
  scene: Scene,
  local: number,
): ComparedLayer[] {
  return frame.layers.map((layer) => {
    const planned = scaledPlanned(film, frame, layer);
    const match = findLayer(scene, local, layer.id);

    if (match === undefined) return { planned, found: false, visible: false };

    return {
      planned,
      actual: actualBox(film, scene, match, local),
      found: true,
      visible: visibleAt(match, local, scene.frames),
    };
  });
}

const movedFrom = (planned: Box, actual: Box, film: Composition) =>
  Math.abs(actual.x - planned.x) > film.width * 0.02 ||
  Math.abs(actual.y - planned.y) > film.height * 0.02;

const resizedFrom = (planned: Box, actual: Box) =>
  Math.abs(actual.width - planned.width) > planned.width * 0.03 ||
  Math.abs(actual.height - planned.height) > planned.height * 0.03;

const coincidePlanned = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) <= 1 &&
  Math.abs(a.y - b.y) <= 1 &&
  Math.abs(a.width - b.width) <= 1 &&
  Math.abs(a.height - b.height) <= 1;

const coincideActual = (a: Box, b: Box, film: Composition) =>
  Math.abs(a.x - b.x) <= film.width * 0.02 &&
  Math.abs(a.y - b.y) <= film.height * 0.02 &&
  Math.abs(a.width - b.width) <= Math.max(a.width, b.width) * 0.03 &&
  Math.abs(a.height - b.height) <= Math.max(a.height, b.height) * 0.03;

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

export function checkShot(
  film: Composition,
  shot: FramedShot,
  number: number,
  frame: number,
  by: ShotCheck["by"],
): ShotCheck {
  const present = nearestPresentFrame(film, shot.id, frame);

  if (Option.isNone(present)) {
    const checks = unfilmedChecks(shot.frame, film);

    return {
      shot: shot.id,
      number,
      frame,
      by,
      state: "changed",
      layers: checks,
    };
  }

  const checkedFrame = present.value;
  const placed = frameInFilm(film, shot.id, checkedFrame);

  if (Option.isNone(placed)) {
    const checks = unfilmedChecks(shot.frame, film);

    return {
      shot: shot.id,
      number,
      frame: checkedFrame,
      by,
      state: "changed",
      layers: checks,
    };
  }

  const { scene, local, seconds } = placed.value;
  const compared = compareLayers(film, shot.frame, scene, local);

  const issues: Issue[][] = compared.map((entry) => {
    if (!entry.found) return ["missing"];

    if (!entry.visible) return ["hidden"];

    const list: Issue[] = [];

    if (entry.actual !== undefined && movedFrom(entry.planned, entry.actual, film))
      list.push("moved");

    if (entry.actual !== undefined && resizedFrom(entry.planned, entry.actual))
      list.push("resized");

    return list;
  });

  const apartFrom: number[][] = compared.map(() => []);

  for (let i = 0; i < compared.length; i++) {
    const a = compared[i];

    if (a === undefined) continue;

    for (let j = i + 1; j < compared.length; j++) {
      const b = compared[j];

      if (b === undefined) continue;

      if (
        !coincidePlanned(a.planned, b.planned) ||
        !a.visible ||
        !b.visible ||
        a.actual === undefined ||
        b.actual === undefined ||
        coincideActual(a.actual, b.actual, film)
      )
        continue;

      const listA = issues[i];
      const listB = issues[j];

      if (listA !== undefined && !listA.includes("apart")) listA.push("apart");

      if (listB !== undefined && !listB.includes("apart")) listB.push("apart");
      apartFrom[i]?.push(j);
      apartFrom[j]?.push(i);
    }
  }

  const layers: LayerCheck[] = shot.frame.layers.map((layer, index) => {
    const entry = compared[index];
    const planned = entry?.planned ?? scaledPlanned(film, shot.frame, layer);

    const partners = (apartFrom[index] ?? [])
      .toSorted((x, y) => x - y)
      .flatMap((partner) => {
        const id = shot.frame.layers[partner]?.id;

        return id === undefined ? [] : [id];
      });

    return {
      layer: layer.id,
      planned,
      ...(entry?.actual !== undefined && { actual: entry.actual }),
      issues: issues[index] ?? ["missing"],
      ...(partners.length > 0 && { apartFrom: partners }),
    };
  });

  const changed = !playsWhole(film, shot.id);

  const state: ShotCheck["state"] = changed
    ? "changed"
    : layers.some((layer) => layer.issues.length > 0)
      ? "differs"
      : "matches";

  return {
    shot: shot.id,
    number,
    frame: checkedFrame,
    by,
    time: seconds,
    state,
    layers,
  };
}

const MAX_SCAN = 900;

const MISSING_PENALTY = 1000;

const HIDDEN_PENALTY = 500;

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

function scoreAt(film: Composition, frame: StyleFrame, scene: Scene, local: number): number {
  const compared = compareLayers(film, frame, scene, local);

  return compared.reduce((score, entry) => {
    if (!entry.found) return score + MISSING_PENALTY;

    if (!entry.visible || entry.actual === undefined) return score + HIDDEN_PENALTY;

    const center = Math.hypot(
      (entry.actual.x - entry.planned.x) / film.width,
      (entry.actual.y - entry.planned.y) / film.height,
    );

    const size =
      Math.abs(entry.actual.width - entry.planned.width) / Math.max(1, entry.planned.width) +
      Math.abs(entry.actual.height - entry.planned.height) / Math.max(1, entry.planned.height);

    return score + center + size;
  }, 0);
}

export function bestFrame(
  film: Composition,
  shotId: string,
  styleFrame: StyleFrame,
): Option.Option<number> {
  let best: { readonly frame: number; readonly score: number } | undefined;

  for (const frame of plannedFrames(film, shotId)) {
    const placed = frameInFilm(film, shotId, frame);

    if (Option.isNone(placed)) continue;
    const score = scoreAt(film, styleFrame, placed.value.scene, placed.value.local);

    if (best === undefined || score <= best.score) best = { frame, score };
  }

  return best === undefined ? Option.none() : Option.some(best.frame);
}
