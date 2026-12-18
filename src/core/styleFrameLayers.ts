import { clipSpan } from "./clipSlice.ts";
import {
  layerBounds,
  placement,
  progressAt,
  secondsAt,
  timeline,
  type Composition,
  type Scene,
  type Visual,
} from "./composition.ts";
import type { LayerCheck } from "./styleCheckSchema.ts";
import type { StyleFrame } from "./styleFrame.ts";

type Box = LayerCheck["planned"];

type Issue = LayerCheck["issues"][number];

type StyleLayer = StyleFrame["layers"][number];

export interface VisibleInstance {
  readonly layer: Visual;
  readonly actual: Box;
  readonly approved: boolean;
  readonly moving: boolean;
}

export interface ResolvedLayer {
  readonly planned: Box;
  readonly matched: boolean;
  readonly instances: readonly VisibleInstance[];
}

export interface ApartSite {
  readonly frame: number;
  readonly time: number;
}

export interface ApartFinding extends ApartSite {
  readonly a: number;
  readonly b: number;
  readonly timeline: number;
}

const ARTWORK = /^history\/compositions\/assets\/([a-f0-9]{64})\.[a-z0-9]+$/iu;

export const artworkIdentity = (src: string) => ARTWORK.exec(src)?.[1]?.toLowerCase() ?? src;

export const visibleAt = (layer: Visual, local: number, frames: number) =>
  (layer.from ?? 0) <= local && local < (layer.until ?? frames) && (layer.opacity ?? 1) !== 0;

export const scaledPlanned = (
  film: Pick<Composition, "width" | "height">,
  frame: StyleFrame,
  layer: StyleLayer,
): Box => ({
  x: layer.x * (film.width / frame.width),
  y: layer.y * (film.height / frame.height),
  width: layer.width * (film.width / frame.width),
  height: layer.height * (film.height / frame.height),
});

export const movedFrom = (planned: Box, actual: Box, film: Pick<Composition, "width" | "height">) =>
  Math.abs(actual.x - planned.x) > film.width * 0.02 ||
  Math.abs(actual.y - planned.y) > film.height * 0.02;

export const resizedFrom = (planned: Box, actual: Box) =>
  Math.abs(actual.width - planned.width) > planned.width * 0.03 ||
  Math.abs(actual.height - planned.height) > planned.height * 0.03;

export const coincidePlanned = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) <= 1 &&
  Math.abs(a.y - b.y) <= 1 &&
  Math.abs(a.width - b.width) <= 1 &&
  Math.abs(a.height - b.height) <= 1;

const positionsCoincide = (a: Box, b: Box, film: Pick<Composition, "width" | "height">) =>
  Math.abs(a.x - b.x) <= film.width * 0.02 && Math.abs(a.y - b.y) <= film.height * 0.02;

const sizesCoincide = (a: Box, b: Box) =>
  Math.abs(a.width - b.width) <= Math.max(a.width, b.width) * 0.03 &&
  Math.abs(a.height - b.height) <= Math.max(a.height, b.height) * 0.03;

const approvedArtwork = (layer: Visual, style: StyleLayer) =>
  layer.kind === "image" && artworkIdentity(layer.src) === artworkIdentity(style.src);

function instanceAt(
  film: Pick<Composition, "width" | "height">,
  scene: Scene,
  style: StyleLayer,
  layer: Visual,
  local: number,
): VisibleInstance {
  const span = placement(layer, scene.frames);
  const bounds = layerBounds(layer, span, local, film.width);

  return {
    layer,
    actual: {
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height / 2,
      width: bounds.width,
      height: bounds.height,
    },
    approved: approvedArtwork(layer, style),
    moving: (span.dx !== 0 || span.dy !== 0) && progressAt(layer, span, local) < 1,
  };
}

export interface LayerVerdict {
  readonly issues: Issue[];
  readonly actual?: Box;
}

export function resolveLayer(
  film: Pick<Composition, "width" | "height">,
  frame: StyleFrame,
  scene: Scene,
  style: StyleLayer,
  local: number,
  fallbackArtwork: boolean,
): ResolvedLayer {
  const planned = scaledPlanned(film, frame, style);

  const named = scene.layers.filter(
    (layer) => layer.id === style.id || layer.originId === style.id,
  );

  const visibleNamed = named.filter((layer) => visibleAt(layer, local, scene.frames));
  let matched = named.length > 0;
  let chosen = visibleNamed;

  if (chosen.length === 0 && fallbackArtwork) {
    const artwork = scene.layers.filter((layer) => approvedArtwork(layer, style));

    if (artwork.length > 0) matched = true;

    chosen = artwork.filter((layer) => visibleAt(layer, local, scene.frames));
  }

  return {
    planned,
    matched,
    instances: chosen.map((layer) => instanceAt(film, scene, style, layer, local)),
  };
}

export function layerVerdict(
  film: Pick<Composition, "width" | "height">,
  resolved: ResolvedLayer,
): LayerVerdict {
  if (resolved.instances.length === 0) return { issues: [resolved.matched ? "hidden" : "missing"] };

  const issues: Issue[] = [];
  let actual: Box | undefined;
  let offending = false;

  for (const instance of resolved.instances) {
    const own: Issue[] = [];

    if (!instance.approved) own.push("replaced");

    if (movedFrom(resolved.planned, instance.actual, film)) own.push("moved");

    if (resizedFrom(resolved.planned, instance.actual)) own.push("resized");

    for (const issue of own) if (!issues.includes(issue)) issues.push(issue);

    if (!offending && own.length > 0) {
      actual = instance.actual;
      offending = true;
    }
  }

  const chosen = offending ? actual : resolved.instances[0]?.actual;

  return { issues, ...(chosen !== undefined && { actual: chosen }) };
}

export function pairApart(
  film: Pick<Composition, "width" | "height">,
  a: ResolvedLayer,
  b: ResolvedLayer,
): boolean {
  if (!coincidePlanned(a.planned, b.planned)) return false;

  if (a.instances.length === 0 || b.instances.length === 0) return false;

  for (const first of a.instances) {
    for (const second of b.instances) {
      if (!sizesCoincide(first.actual, second.actual)) return true;

      if (first.moving === second.moving && !positionsCoincide(first.actual, second.actual, film))
        return true;
    }
  }

  return false;
}

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, value));

const plannedFrameAt = (from: number, until: number, frames: number, local: number) => {
  const minimum = Math.max(0, Math.ceil(from));
  const maximum = Math.max(minimum, Math.ceil(until) - 1);

  return clamp(Math.round(from + (local * (until - from)) / frames), minimum, maximum);
};

export function scanApart(
  film: Composition,
  style: StyleFrame,
  shotId: string,
  pairs: ReadonlyArray<readonly [number, number]>,
): ApartFinding[] {
  if (pairs.length === 0) return [];

  const remaining = [...pairs];
  const findings: ApartFinding[] = [];

  for (const shot of timeline(film)) {
    const clip = clipSpan(shot.scene);

    if (clip.id !== shotId || clip.until <= clip.from || remaining.length === 0) continue;

    for (let local = 0; local < shot.scene.frames && remaining.length > 0; local++) {
      const resolved = new Map<number, ResolvedLayer>();

      const at = (index: number) => {
        const cached = resolved.get(index);

        if (cached !== undefined) return cached;

        const layer = style.layers[index];

        if (layer === undefined) return undefined;

        const value = resolveLayer(film, style, shot.scene, layer, local, false);

        resolved.set(index, value);

        return value;
      };

      for (let position = 0; position < remaining.length;) {
        const pair = remaining[position];

        if (pair === undefined) break;

        const a = at(pair[0]);
        const b = at(pair[1]);

        if (a !== undefined && b !== undefined && pairApart(film, a, b)) {
          const atFrame = shot.from + local;

          findings.push({
            a: pair[0],
            b: pair[1],
            timeline: atFrame,
            frame: plannedFrameAt(clip.from, clip.until, shot.scene.frames, local),
            time: secondsAt(film.fps, atFrame),
          });
          remaining.splice(position, 1);
        } else {
          position++;
        }
      }
    }
  }

  return findings;
}
