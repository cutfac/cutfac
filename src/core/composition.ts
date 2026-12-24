import { Option, Schema } from "effect";

import { alignedClips } from "./clipSlice.ts";
import {
  audio,
  dimension,
  footage,
  localFile,
  Scene,
  textHeight,
  voice,
  type Caption,
  Visual,
} from "./compositionScene.ts";
import {
  afterFrames,
  FrameRange,
  FrameRate,
  secondsAt,
  type FrameCount,
  type TimelineFrame,
  type SceneFrame,
} from "./compositionTime.ts";
import { hasMotion, sameEffects, sceneUsesGpuFeatures } from "./compositionTransform.ts";

export { sceneUsesGpuFeatures };

export const usesGpuFeatures = (film: Composition): boolean =>
  film.scenes.some(sceneUsesGpuFeatures);

export {
  Caption,
  Visual,
  Scene,
  textHeight,
  sourceAt,
  pictureAt,
  type Track,
} from "./compositionScene.ts";

export {
  afterFrames,
  FrameIndex,
  FrameRange,
  FrameRate,
  secondsAt,
  frameAt,
  frameUntil,
  sampleAt,
  type FrameCount,
  type Frames,
  type TimelineFrame,
  type SourceFrame,
  type SceneFrame,
  type Samples,
  type TimeSeconds,
} from "./compositionTime.ts";

export const COMPOSITION_FILE = "composition.json";

export const COMPOSITION_COMMAND = "Cutfac composition";

export const MAX_COMPOSITION_BYTES = 512 * 1024;

export const Composition = Schema.Struct({
  version: Schema.Literal(1),
  output: localFile.check(Schema.isPattern(/^[^/]+\.mp4$/iu)),
  width: dimension,
  height: dimension,
  fps: FrameRate,
  music: Schema.optionalKey(audio),
  scenes: Schema.Array(Scene).check(Schema.isMinLength(1), Schema.isMaxLength(256)),
}).check(
  Schema.makeFilter((film) => {
    const ids = new Set<string>();

    if (film.width * film.height > 4096 * 2160)
      return "Maximum canvas is 4096 × 2160 or equivalent";

    for (const scene of film.scenes) {
      if (ids.has(scene.id)) return `Duplicate scene ${scene.id}`;
      ids.add(scene.id);

      if (scene.layers.some((l) => l.kind === "text" && textHeight(l) * film.width > 9_000_000))
        return `Text is too large in ${scene.id}`;
    }

    if (sources(film).length > 128) return "Use at most 128 assets per composition";

    if (sources(film).some((path) => path.toLowerCase() === film.output.toLowerCase()))
      return "The output cannot be a source";

    return secondsAt(film.fps, totalFrames(film)) <= 3600 || "Use a timeline of at most one hour";
  }),
);

export type Composition = typeof Composition.Type;

export const CompositionJson = Schema.fromJsonString(Composition, { space: 2 });

export const defineVideo = (film: Composition) => Composition.make(film);

export const defineScene = (scene: Scene) => Scene.make(scene);

export const totalFrames = (film: Composition): FrameCount =>
  film.scenes.reduce((n, scene) => n + scene.frames, 0);

export const captionKey = (caption: Caption, width: number) =>
  [width, caption.size, caption.color, caption.text].join(":");

export function layerSources(layer: Visual): readonly string[] {
  if (layer.kind === "image") return [layer.src];

  if (layer.kind === "scene3d")
    return layer.objects.flatMap((object) => (object.kind === "glb" ? [object.src] : []));

  return [];
}

export function sources(film: Composition) {
  const paths = new Set<string>();

  if (film.music !== undefined) paths.add(film.music.src);

  for (const scene of film.scenes) {
    if (scene.video !== undefined) paths.add(scene.video.src);

    if (scene.audio !== undefined) paths.add(scene.audio.src);

    if (scene.clipAudio !== undefined) paths.add(scene.clipAudio.src);

    for (const layer of scene.layers) for (const src of layerSources(layer)) paths.add(src);
  }

  return [...paths];
}

export interface Shot extends FrameRange {
  readonly scene: Scene;
}

export function timeline(film: Composition): Shot[] {
  let at: TimelineFrame = 0;

  return film.scenes.map((scene) => {
    const from = at;
    at = afterFrames(at, scene.frames);

    return { scene, from, until: at };
  });
}

export function sceneAt(shots: readonly Shot[], frameIndex: TimelineFrame) {
  return Option.fromUndefinedOr(shots.find((s) => frameIndex >= s.from && frameIndex < s.until));
}

export function placement(layer: Visual, frames: FrameCount) {
  const from: SceneFrame = layer.from ?? 0;
  const until: SceneFrame = Math.min(layer.until ?? frames, frames);
  const motion = layer.motion;
  const origin = motion?.from ?? from;

  return {
    origin,
    from,
    until,
    dx: (layer.toX ?? layer.x) - layer.x,
    dy: (layer.toY ?? layer.y) - layer.y,
    steps: Math.max(1, (motion?.until ?? until) - origin - 1),
  };
}

export function progressAt(layer: Visual, span: ReturnType<typeof placement>, index: SceneFrame) {
  const t = Math.min(1, Math.max(0, (index - span.origin) / span.steps));

  switch (layer.easing) {
    case "easeIn":
      return t * t;
    case "easeOut":
      return t * (2 - t);
    case "easeInOut":
      return t * t * (3 - 2 * t);
    case "spring":
      return t === 0 || t === 1
        ? t
        : 1 - Math.exp(-7 * t) * (Math.cos(9 * t) + (7 / 9) * Math.sin(9 * t));
    default:
      return t;
  }
}

function boundsAt(
  layer: Visual,
  span: ReturnType<typeof placement>,
  t: number,
  canvasWidth: number,
) {
  const width = layer.kind === "text" ? canvasWidth : layer.width;
  const height = layer.kind === "text" ? textHeight(layer) : layer.height;
  const x = Math.round(layer.x - width / 2 + span.dx * t);
  const y = Math.round(layer.y - height / 2 + span.dy * t);

  return { x, y, width, height };
}

export function layerBounds(
  layer: Visual,
  span: ReturnType<typeof placement>,
  index: SceneFrame,
  canvasWidth: number,
) {
  return boundsAt(layer, span, progressAt(layer, span, index), canvasWidth);
}

export function layerTransform(
  layer: Visual,
  span: ReturnType<typeof placement>,
  index: SceneFrame,
  canvasWidth: number,
) {
  const t = progressAt(layer, span, index);
  const interpolate = (start: number, end = start) => (t === 1 ? end : start + (end - start) * t);

  const scale = (start = 1, end = start) =>
    t > 1 ? Math.max(0.01, interpolate(start, end)) : interpolate(start, end);

  return {
    ...boundsAt(layer, span, t, canvasWidth),
    scaleX: scale(layer.scaleX, layer.toScaleX),
    scaleY: scale(layer.scaleY, layer.toScaleY),
    rotation: interpolate(layer.rotation ?? 0, layer.toRotation) * (Math.PI / 180),
    anchorX: layer.anchorX ?? 0.5,
    anchorY: layer.anchorY ?? 0.5,
    opacity: layer.opacity ?? 1,
  };
}

export function fadeAt(scene: Scene, index: SceneFrame) {
  const start = scene.fadeIn ?? 0;
  const end = scene.fadeOut ?? 0;

  return Math.min(
    1,
    start > 0 ? (index + (scene.fadeInOffset ?? 0)) / start : 1,
    end > 0 ? (scene.frames - index - 1 + (scene.fadeOutOffset ?? 0)) / end : 1,
  );
}

// Keep the longest run in relative order. Insertions and cuts shift absolute times.
function unmoved(shots: readonly Shot[], previous: ReadonlyMap<string, Shot>) {
  const tails: Shot[] = [];
  const prior = new Map<string, Shot>();

  for (const shot of shots) {
    const old = previous.get(shot.scene.id);

    if (old === undefined) continue;
    const i = tails.findIndex((s) => s.from > old.from);
    const at = i === -1 ? tails.length : i;
    const before = tails[at - 1];

    if (before !== undefined) prior.set(shot.scene.id, before);
    tails[at] = old;
  }

  const stable = new Set<string>();

  for (let shot = tails.at(-1); shot !== undefined; shot = prior.get(shot.scene.id)) {
    if (stable.has(shot.scene.id)) break;
    stable.add(shot.scene.id);
  }

  return stable;
}

const sameMusic = Schema.toEquivalence(Schema.UndefinedOr(voice));

const sameScene = Schema.toEquivalence(Scene);

const sameLayers = Schema.toEquivalence(Schema.Array(Visual));

export function activeLayers(scene: Scene, from: SceneFrame, until: SceneFrame) {
  return scene.layers.filter(
    (layer) =>
      layer.opacity !== 0 && (layer.from ?? 0) < until && from < (layer.until ?? scene.frames),
  );
}

export function relativeLayer(
  layer: Visual,
  frames: FrameCount,
  from: SceneFrame,
  until: SceneFrame,
): Visual {
  const span = placement(layer, frames);
  const moves = hasMotion(layer);
  const { originId: _, ...visible } = layer;

  return {
    ...visible,
    id: "_",
    from: Math.max(from, span.from),
    until: Math.min(until, span.until),
    ...(moves && { motion: layer.motion ?? { from: span.from, until: span.until } }),
  };
}

function layerChanges(a: Scene, b: Scene, offset: number, replaced: ReadonlySet<string>) {
  const edges = new Set<number>([0, b.frames]);

  for (const scene of [a, b]) {
    edges.add(scene.fadeIn ?? 0);
    edges.add(scene.frames - (scene.fadeOut ?? 0));

    for (const layer of scene.layers) {
      edges.add(layer.from ?? 0);
      edges.add(layer.until ?? scene.frames);
    }
  }

  const changes: FrameRange[] = [];
  const sorted = [...edges].toSorted((x, y) => x - y);
  let from = 0;

  for (const until of sorted) {
    if (until <= from) continue;
    const first = activeLayers(a, from, until);
    const last = activeLayers(b, from, until);
    const slice = (layer: Visual) => relativeLayer(layer, b.frames, from, until);

    const faded =
      (a.fadeIn !== b.fadeIn && from < Math.max(a.fadeIn ?? 0, b.fadeIn ?? 0)) ||
      (a.fadeOut !== b.fadeOut && until > b.frames - Math.max(a.fadeOut ?? 0, b.fadeOut ?? 0));

    if (
      faded ||
      last.some((layer) => layerSources(layer).some((src) => replaced.has(src))) ||
      !sameLayers(first.map(slice), last.map(slice))
    ) {
      const prior = changes.at(-1);

      if (prior?.until === offset + from) changes.pop();
      changes.push({
        from: prior?.until === offset + from ? prior.from : offset + from,
        until: offset + until,
      });
    }

    from = until;
  }

  return changes;
}

const sameTrack = Schema.toEquivalence(Schema.UndefinedOr(footage));

export function changedRanges(
  before: Composition,
  after: Composition,
  replaced: ReadonlySet<string> = new Set(),
) {
  const align = alignedClips(before.scenes, after.scenes);
  const was = timeline({ ...before, scenes: align(before.scenes) });
  const previous = new Map(was.map((s) => [s.scene.id, s]));

  const reset =
    before.width !== after.width ||
    before.height !== after.height ||
    before.fps.num !== after.fps.num ||
    before.fps.den !== after.fps.den ||
    !sameMusic(before.music, after.music) ||
    (after.music !== undefined && replaced.has(after.music.src));

  const ranges: FrameRange[] = [];
  const next = timeline({ ...after, scenes: align(after.scenes) });
  const stable = unmoved(next, previous);

  for (const shot of next) {
    const old = previous.get(shot.scene.id);

    const scene = shot.scene;
    const prior = old?.scene;

    if (
      reset ||
      prior === undefined ||
      !stable.has(scene.id) ||
      prior.frames !== scene.frames ||
      prior.background !== scene.background ||
      !sameEffects(prior, scene) ||
      prior.fadeInOffset !== scene.fadeInOffset ||
      prior.fadeOutOffset !== scene.fadeOutOffset ||
      !sameTrack(prior.video, scene.video) ||
      !sameTrack(prior.clipAudio, scene.clipAudio) ||
      (scene.clipAudio !== undefined && replaced.has(scene.clipAudio.src)) ||
      !sameMusic(prior.audio, scene.audio) ||
      (scene.video !== undefined && replaced.has(scene.video.src)) ||
      (scene.audio !== undefined && replaced.has(scene.audio.src))
    ) {
      ranges.push({ from: shot.from, until: shot.until });
    } else if (replaced.size > 0 || !sameScene(prior, scene)) {
      ranges.push(...layerChanges(prior, scene, shot.from, replaced));
    }
  }

  const byId = new Map(next.map((s) => [s.scene.id, s]));
  let cut = false;

  const mark = (from: number) => {
    if (!ranges.some((r) => r.from <= from && from < r.until))
      ranges.push({ from, until: from + 1 });
  };

  for (const shot of was) {
    const current = byId.get(shot.scene.id);

    if (cut && current !== undefined) mark(current.from);
    cut = current === undefined;
  }

  if (cut) mark(totalFrames(after) - 1);

  return ranges.toSorted((a, b) => a.from - b.from);
}

export const LiveComposition = Schema.Struct({
  film: Composition,
  revision: Schema.String,
  assets: Schema.Record(Schema.String, Schema.String),
  changes: Schema.Array(FrameRange),
  sinceExport: Schema.optionalKey(Schema.Array(FrameRange)),
  published: Schema.Boolean,
});

export type LiveComposition = typeof LiveComposition.Type;
