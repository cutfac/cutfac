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
import type { LayerCheck } from "./styleCheckSchema.ts";
import type { StyleFrame } from "./styleFrame.ts";

type Box = LayerCheck["planned"];

type Issue = LayerCheck["issues"][number];

type StyleLayer = StyleFrame["layers"][number];

type Span = ReturnType<typeof placement>;

export const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, value));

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

export interface StyleLayerContext {
  readonly index: number;
  readonly layer: StyleLayer;
  readonly planned: Box;
  readonly artwork: string;
  readonly uniqueArtwork: boolean;
  readonly fullCanvas: boolean;
}

export interface StyleContext {
  readonly layers: readonly StyleLayerContext[];
}

interface SceneLayerContext {
  readonly layer: Visual;
  readonly artwork: string | undefined;
  readonly moving: boolean;
  readonly span: Span;
  readonly from: number;
  readonly until: number;
  readonly visible: boolean;
}

export interface SceneContext {
  readonly frames: number;
  readonly byName: ReadonlyMap<string, readonly SceneLayerContext[]>;
  readonly byArtwork: ReadonlyMap<string, readonly SceneLayerContext[]>;
}

export interface ShotContext {
  readonly style: StyleContext;
  readonly scenes: Map<Scene, SceneContext>;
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

export const coversFrame = (film: Pick<Composition, "width" | "height">, planned: Box) => {
  const full = {
    x: film.width / 2,
    y: film.height / 2,
    width: film.width,
    height: film.height,
  };

  return !movedFrom(planned, full, film) && !resizedFrom(planned, full);
};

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

export function prepareStyle(
  film: Pick<Composition, "width" | "height">,
  frame: StyleFrame,
): StyleContext {
  const identities = frame.layers.map((layer) => artworkIdentity(layer.src));
  const counts = new Map<string, number>();

  for (const identity of identities) counts.set(identity, (counts.get(identity) ?? 0) + 1);

  const layers = frame.layers.map((layer, index): StyleLayerContext => {
    const artwork = identities[index] ?? "";
    const planned = scaledPlanned(film, frame, layer);

    return {
      index,
      layer,
      planned,
      artwork,
      uniqueArtwork: counts.get(artwork) === 1,
      fullCanvas: coversFrame(film, planned),
    };
  });

  return { layers };
}

export function coincidingPairs(style: StyleContext): Array<readonly [number, number]> {
  const pairs: Array<readonly [number, number]> = [];

  for (let i = 0; i < style.layers.length; i++) {
    const a = style.layers[i];

    if (a === undefined || a.fullCanvas) continue;

    for (let j = i + 1; j < style.layers.length; j++) {
      const b = style.layers[j];

      if (b === undefined || b.fullCanvas || !coincidePlanned(a.planned, b.planned)) continue;
      pairs.push([i, j]);
    }
  }

  return pairs;
}

const addTo = (map: Map<string, SceneLayerContext[]>, key: string, layer: SceneLayerContext) => {
  const list = map.get(key);

  if (list === undefined) map.set(key, [layer]);
  else list.push(layer);
};

function prepareScene(scene: Scene): SceneContext {
  const byName = new Map<string, SceneLayerContext[]>();
  const byArtwork = new Map<string, SceneLayerContext[]>();

  for (const layer of scene.layers) {
    const context: SceneLayerContext = {
      layer,
      artwork: layer.kind === "image" ? artworkIdentity(layer.src) : undefined,
      moving: (layer.toX ?? layer.x) !== layer.x || (layer.toY ?? layer.y) !== layer.y,
      span: placement(layer, scene.frames),
      from: layer.from ?? 0,
      until: layer.until ?? scene.frames,
      visible: (layer.opacity ?? 1) !== 0,
    };

    addTo(byName, layer.id, context);

    if (layer.originId !== undefined && layer.originId !== layer.id)
      addTo(byName, layer.originId, context);

    if (context.artwork !== undefined) addTo(byArtwork, context.artwork, context);
  }

  return { frames: scene.frames, byName, byArtwork };
}

export function prepareShot(
  film: Pick<Composition, "width" | "height">,
  frame: StyleFrame,
): ShotContext {
  return { style: prepareStyle(film, frame), scenes: new Map() };
}

export function sceneOf(context: ShotContext, scene: Scene): SceneContext {
  const existing = context.scenes.get(scene);

  if (existing !== undefined) return existing;

  const prepared = prepareScene(scene);

  context.scenes.set(scene, prepared);

  return prepared;
}

const isVisible = (layer: SceneLayerContext, local: number) =>
  layer.visible && layer.from <= local && local < layer.until;

export interface LayerVerdict {
  readonly issues: Issue[];
  readonly actual?: Box;
}

export function resolveLayer(
  film: Pick<Composition, "width" | "height">,
  style: StyleContext,
  scene: SceneContext,
  index: number,
  local: number,
): ResolvedLayer {
  const prepared = style.layers[index];

  if (prepared === undefined)
    return { planned: { x: 0, y: 0, width: 0, height: 0 }, matched: false, instances: [] };

  const named = scene.byName.get(prepared.layer.id) ?? [];
  let matched = named.length > 0;

  const visibleNamed: SceneLayerContext[] = [];

  for (const layer of named) if (isVisible(layer, local)) visibleNamed.push(layer);

  let chosen: readonly SceneLayerContext[] = visibleNamed;

  if (chosen.length === 0 && prepared.uniqueArtwork) {
    const artwork = scene.byArtwork.get(prepared.artwork) ?? [];

    if (artwork.length > 0) matched = true;

    const visible: SceneLayerContext[] = [];

    for (const layer of artwork) if (isVisible(layer, local)) visible.push(layer);
    chosen = visible;
  }

  const instances: VisibleInstance[] = [];

  for (const layer of chosen) {
    const bounds = layerBounds(layer.layer, layer.span, local, film.width);

    instances.push({
      layer: layer.layer,
      actual: {
        x: bounds.x + bounds.width / 2,
        y: bounds.y + bounds.height / 2,
        width: bounds.width,
        height: bounds.height,
      },
      approved: layer.artwork !== undefined && layer.artwork === prepared.artwork,
      moving: layer.moving,
    });
  }

  return { planned: prepared.planned, matched, instances };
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

const instanceMatches = (
  film: Pick<Composition, "width" | "height">,
  first: VisibleInstance,
  second: VisibleInstance,
) =>
  sizesCoincide(first.actual, second.actual) &&
  (first.moving !== second.moving || positionsCoincide(first.actual, second.actual, film));

const instancesApart = (
  film: Pick<Composition, "width" | "height">,
  a: ResolvedLayer,
  b: ResolvedLayer,
) => {
  if (a.instances.length === 0 || b.instances.length === 0) return false;

  const matched = (source: ResolvedLayer, target: ResolvedLayer) =>
    source.instances.every((instance) =>
      target.instances.some((other) => instanceMatches(film, instance, other)),
    );

  return !matched(a, b) || !matched(b, a);
};

export function pairApart(
  film: Pick<Composition, "width" | "height">,
  a: ResolvedLayer,
  b: ResolvedLayer,
): boolean {
  if (!coincidePlanned(a.planned, b.planned)) return false;

  if (coversFrame(film, a.planned) || coversFrame(film, b.planned)) return false;

  return instancesApart(film, a, b);
}

const plannedFrameAt = (from: number, until: number, frames: number, local: number) => {
  const minimum = Math.max(0, Math.ceil(from));
  const maximum = Math.max(minimum, Math.ceil(until) - 1);

  return clamp(Math.round(from + (local * (until - from)) / frames), minimum, maximum);
};

interface ApartRun {
  readonly startFrame: number;
  readonly startTime: number;
  readonly startTimeline: number;
  readonly lastTimeline: number;
  readonly length: number;
}

interface ScanningPair {
  readonly a: number;
  readonly b: number;
  run: ApartRun | undefined;
}

export function scanApart(
  film: Composition,
  context: ShotContext,
  shotId: string,
  pairs: ReadonlyArray<readonly [number, number]>,
): ApartFinding[] {
  if (pairs.length === 0) return [];

  const remaining: ScanningPair[] = pairs.map(([a, b]) => ({ a, b, run: undefined }));
  const findings: ApartFinding[] = [];
  const minimumFrames = Math.max(2, Math.ceil((film.fps.num / film.fps.den) * 0.1));
  const resolved: Array<ResolvedLayer | undefined> = [];
  const stamps: number[] = [];
  let stamp = 0;

  for (const shot of timeline(film)) {
    const clip = clipSpan(shot.scene);

    if (clip.id !== shotId || clip.until <= clip.from || remaining.length === 0) continue;

    const scene = sceneOf(context, shot.scene);

    for (let local = 0; local < shot.scene.frames && remaining.length > 0; local++) {
      stamp++;

      const at = (index: number) => {
        const cached = resolved[index];

        if (stamps[index] === stamp && cached !== undefined) return cached;

        const value = resolveLayer(film, context.style, scene, index, local);

        resolved[index] = value;
        stamps[index] = stamp;

        return value;
      };

      const atFrame = shot.from + local;

      for (let position = 0; position < remaining.length;) {
        const pair = remaining[position];

        if (pair === undefined) break;

        const a = at(pair.a);
        const b = at(pair.b);

        if (a === undefined || b === undefined || !instancesApart(film, a, b)) {
          pair.run = undefined;
          position++;
          continue;
        }

        const previous = pair.run;

        const run: ApartRun =
          previous !== undefined && previous.lastTimeline === atFrame - 1
            ? {
                ...previous,
                lastTimeline: atFrame,
                length: previous.length + 1,
              }
            : {
                startFrame: plannedFrameAt(clip.from, clip.until, shot.scene.frames, local),
                startTime: secondsAt(film.fps, atFrame),
                startTimeline: atFrame,
                lastTimeline: atFrame,
                length: 1,
              };

        pair.run = run;

        if (run.length >= minimumFrames) {
          findings.push({
            a: pair.a,
            b: pair.b,
            timeline: run.startTimeline,
            frame: run.startFrame,
            time: run.startTime,
          });
          remaining.splice(position, 1);
          continue;
        }

        position++;
      }
    }
  }

  return findings;
}
