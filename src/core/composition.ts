import { Option, Schema } from "effect";

import {
  afterFrames,
  ClipSpan,
  FrameRange,
  FrameRate,
  measure,
  secondsAt,
  type FrameCount,
  type TimelineFrame,
  type SceneFrame,
  type SourceFrame,
} from "./compositionTime.ts";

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

const frame = measure<SceneFrame>();

const count = measure<FrameCount>();

export const COMPOSITION_FILE = "composition.json";

export const COMPOSITION_COMMAND = "Cutfac composition";

export const MAX_COMPOSITION_BYTES = 512 * 1024;

const integer = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

const unit = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

const name = Schema.NonEmptyString.check(
  Schema.isMaxLength(96),
  Schema.isPattern(/^[\p{L}\p{N}_-]+$/u),
);

const color = Schema.String.check(Schema.isPattern(/^#[\da-fA-F]{6}$/u));

const dimension = integer(16, 4096).check(Schema.isMultipleOf(2));

const point = integer(-16384, 16384);

const localFile = Schema.NonEmptyString.check(
  Schema.isMaxLength(512),
  Schema.isPattern(/^(?:[^\s./\\:\p{Cc}][^/\\:\p{Cc}]*\/)*[^\s./\\:\p{Cc}][^/\\:\p{Cc}]*$/u),
);

const positionFields = {
  id: name,
  x: point,
  y: point,
  toX: Schema.optionalKey(point),
  toY: Schema.optionalKey(point),
  opacity: Schema.optionalKey(unit),
  easing: Schema.optionalKey(Schema.Literals(["linear", "easeIn", "easeOut", "easeInOut"])),
  from: Schema.optionalKey(frame),
  until: Schema.optionalKey(frame),
};

export const Caption = Schema.Struct({
  ...positionFields,
  kind: Schema.Literal("text"),
  motion: Schema.optionalKey(Schema.Struct({ from: frame, until: frame })),
  linked: Schema.optionalKey(Schema.Boolean),
  text: Schema.NonEmptyString.check(
    Schema.isMaxLength(600),
    Schema.isPattern(/^[^\p{Cc}]+(?:\n[^\p{Cc}]+){0,4}$/u),
  ),
  size: integer(4, 512),
  color,
});

export type Caption = typeof Caption.Type;

const panel = { ...positionFields, width: integer(1, 4096), height: integer(1, 4096) };

export const Visual = Schema.Union([
  Caption,
  Schema.Struct({ ...panel, kind: Schema.Literal("box"), color }),
  Schema.Struct({
    ...panel,
    kind: Schema.Literal("image"),
    src: localFile.check(Schema.isPattern(/\.(png|webp|jpe?g)$/iu)),
  }),
]);

export type Visual = typeof Visual.Type;

const sound = {
  offset: Schema.optionalKey(measure<SourceFrame>()),
  volume: Schema.optionalKey(unit),
};

const audio = Schema.Struct({
  ...sound,
  src: localFile.check(Schema.isPattern(/\.(mp3|m4a|wav|mp4|webm|mov)$/iu)),
});

const footage = Schema.Struct({
  ...sound,
  src: localFile.check(Schema.isPattern(/\.(mp4|m4v|webm|mov)$/iu)),
});

export type Track = typeof audio.Type;

export const Scene = Schema.Struct({
  id: name,
  clip: Schema.optionalKey(ClipSpan),
  frames: measure<FrameCount>(1, 432000),
  background: color,
  video: Schema.optionalKey(footage),
  audio: Schema.optionalKey(audio),
  fadeIn: Schema.optionalKey(count),
  fadeOut: Schema.optionalKey(count),
  layers: Schema.Array(Visual).check(Schema.isMaxLength(48)),
}).check(
  Schema.makeFilter((scene) => {
    const ids = new Set<string>();

    if ((scene.fadeIn ?? 0) + (scene.fadeOut ?? 0) >= scene.frames)
      return "Leave at least one frame between fades";

    for (const layer of scene.layers) {
      if (ids.has(layer.id)) return `Duplicate layer ${layer.id}`;
      ids.add(layer.id);
      const end = layer.until ?? scene.frames;

      if (
        layer.kind === "text" &&
        layer.motion !== undefined &&
        (layer.motion.from > (layer.from ?? 0) ||
          layer.motion.until < end ||
          layer.motion.until > scene.frames)
      )
        return `Motion must include ${layer.id} and stay inside its scene`;

      if ((layer.from ?? 0) >= end || end > scene.frames)
        return `Layer ${layer.id} must have a non-empty range inside the scene`;
    }

    return true;
  }),
);

export type Scene = typeof Scene.Type;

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

export const textHeight = (caption: Caption) =>
  Math.ceil(((caption.text.split("\n").length * 1.25 + 0.5) * caption.size) / 2) * 2;

export const captionKey = (caption: Caption, width: number) =>
  [width, caption.size, caption.color, caption.text].join(":");

export function sources(film: Composition) {
  const paths = new Set<string>();

  if (film.music !== undefined) paths.add(film.music.src);

  for (const scene of film.scenes) {
    if (scene.video !== undefined) paths.add(scene.video.src);

    if (scene.audio !== undefined) paths.add(scene.audio.src);

    for (const layer of scene.layers) if (layer.kind === "image") paths.add(layer.src);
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
  const motion = layer.kind === "text" ? layer.motion : undefined;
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
    default:
      return t;
  }
}

export function layerBounds(
  layer: Visual,
  span: ReturnType<typeof placement>,
  index: SceneFrame,
  canvasWidth: number,
) {
  const t = progressAt(layer, span, index);
  const width = layer.kind === "text" ? canvasWidth : layer.width;
  const height = layer.kind === "text" ? textHeight(layer) : layer.height;
  const x = Math.round(layer.x - width / 2 + span.dx * t);
  const y = Math.round(layer.y - height / 2 + span.dy * t);

  return { x, y, width, height };
}

export function fadeAt(scene: Scene, index: SceneFrame) {
  const start = scene.fadeIn ?? 0;
  const end = scene.fadeOut ?? 0;

  return Math.min(start > 0 ? index / start : 1, end > 0 ? (scene.frames - index - 1) / end : 1);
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
    stable.add(shot.scene.id);
  }

  return stable;
}

const sameMusic = Schema.toEquivalence(Schema.UndefinedOr(audio));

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
  const moves = span.dx !== 0 || span.dy !== 0;

  return {
    ...layer,
    id: "_",
    from: moves && layer.kind !== "text" ? span.from : Math.max(from, span.from),
    until: moves && layer.kind !== "text" ? span.until : Math.min(until, span.until),
    ...(layer.kind === "text" &&
      moves && { motion: layer.motion ?? { from: span.from, until: span.until } }),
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
      last.some((layer) => layer.kind === "image" && replaced.has(layer.src)) ||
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
  const was = timeline(before);
  const previous = new Map(was.map((s) => [s.scene.id, s]));

  const reset =
    before.width !== after.width ||
    before.height !== after.height ||
    before.fps.num !== after.fps.num ||
    before.fps.den !== after.fps.den ||
    !sameMusic(before.music, after.music) ||
    (after.music !== undefined && replaced.has(after.music.src));

  const ranges: FrameRange[] = [];
  const next = timeline(after);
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
      !sameTrack(prior.video, scene.video) ||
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
