import { Effect, Schema } from "effect";

import { GPU_SEGMENT_BYTES } from "../gpuProtocol.ts";
import {
  activeLayers,
  layerSources,
  pictureAt,
  placement,
  sourceAt,
  type Composition,
  type TimelineFrame,
  type Visual,
} from "./composition.ts";
import type { Assets, Part } from "./compositionEncode.ts";
import { hasMotion } from "./compositionTransform.ts";
import { sha256 } from "./crypto.ts";
import { CommandFailed } from "./errors.ts";
import { canonicalJson } from "./json.ts";

export interface Picture {
  readonly key: string;
  readonly part: Part;
}

export function pictureQueue(plan: readonly Picture[], focus?: TimelineFrame) {
  const unique = new Map<string, Picture & { count: number }>();

  const distance = ({ shot, from, until }: Part) =>
    focus === undefined ? 0 : Math.max(shot.from + from - focus, focus - shot.from - until + 1, 0);

  for (const { key, part } of plan) {
    const prior = unique.get(key);
    const count = (prior?.count ?? 0) + part.until - part.from;

    const nearest =
      prior === undefined || distance(part) < distance(prior.part) ? part : prior.part;

    unique.set(key, { key, part: nearest, count });
  }

  return [...unique.values()].toSorted((a, b) => distance(a.part) - distance(b.part));
}

export function gpuParts(film: Composition, parts: readonly Part[]) {
  const { num, den } = film.fps;
  const step = Math.max(1, Math.round((3 * num) / den));
  const fps = num / den;
  // Match the WebCodecs target and leave half the upload limit for bitrate spikes.
  const bitrate = Math.max(1_000_000, Math.round(film.width * film.height * fps * 0.16));
  const maxFrames = Math.max(1, Math.floor(((GPU_SEGMENT_BYTES / 2) * 8 * fps) / bitrate));
  const divisions = Math.ceil(step / maxFrames);

  return parts.flatMap(({ shot, from, until }) => {
    const { scene } = shot;
    const edges = new Set<number>([until]);

    const cut = (frame: number) => {
      if (frame > from && frame < until) edges.add(frame);
    };

    for (let start = Math.floor(from / step) * step; start < until; start += step) {
      for (let i = 0; i < divisions; i++) cut(start + Math.floor((step * i) / divisions));
    }

    for (const layer of activeLayers(scene, from, until)) {
      cut(layer.from ?? 0);
      cut(layer.until ?? scene.frames);
    }

    return [...edges]
      .toSorted((a, b) => a - b)
      .map((end, i, sorted): Part => {
        const begin = sorted[i - 1] ?? from;
        const layers = activeLayers(scene, begin, end);

        return { from: begin, until: end, shot: { ...shot, scene: { ...scene, layers } } };
      });
  });
}

const assetDigest = (assets: Assets, src: string) => {
  const asset = assets.get(src);

  return asset === undefined
    ? Effect.fail(new CommandFailed({ message: `Missing ${src}` }))
    : Effect.succeed(asset.digest);
};

const layerIdentity = Effect.fnUntraced(function* (
  layer: Visual,
  part: Part,
  assets: Assets,
  sources: readonly string[],
) {
  // The bitmap budget counts distinct URLs. Preserve sharing, not the workspace names.
  const source = (src: string) =>
    Effect.map(assetDigest(assets, src), (digest) => ({ digest, slot: sources.indexOf(src) }));

  const { id: _, originId: _origin, from: _from, until: _until, motion, ...style } = layer;
  const span = placement(layer, part.shot.scene.frames);

  // Every active layer covers the entire slice. Only animation needs its original clock.
  const clock = hasMotion(layer)
    ? [span.origin - part.from, (motion?.until ?? span.until) - span.origin]
    : null;

  if (style.kind === "image") return { ...style, clock, src: yield* source(style.src) };

  if (style.kind === "text") {
    const { linked: _linked, ...text } = style;

    return { ...text, clock };
  }

  if (style.kind === "box") return { ...style, clock };

  const objects = yield* Effect.forEach(style.objects, ({ id: _id, ...object }) =>
    Effect.gen(function* () {
      if (object.kind === "primitive") return object;

      return { ...object, src: yield* source(object.src) };
    }),
  );

  return { ...style, clock, objects };
});

const encodeKey = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

export const gpuPicture = Effect.fnUntraced(function* (
  film: Composition,
  part: Part,
  assets: Assets,
  compatibility: string,
  typeface: string,
) {
  const { scene } = part.shot;
  const { video } = scene;
  const start = part.from + (scene.fadeInOffset ?? 0);
  const end = scene.frames - part.until + (scene.fadeOutOffset ?? 0);
  const sources = [...new Set(scene.layers.flatMap(layerSources))];

  const layers = yield* Effect.forEach(scene.layers, (layer) =>
    layerIdentity(layer, part, assets, sources),
  );

  const info = {
    renderer: "webgpu-webcodecs-avc-mp4-v1",
    compatibility,
    width: film.width,
    height: film.height,
    fps: film.fps,
    frames: part.until - part.from,
    background: scene.background,
    grade: scene.grade ?? null,
    blur: scene.blur ?? null,
    fadeIn: start < (scene.fadeIn ?? 0) ? [scene.fadeIn ?? 0, start] : null,
    fadeOut: end < (scene.fadeOut ?? 0) ? [scene.fadeOut ?? 0, end] : null,
    ...(scene.layers.some((layer) => layer.kind === "text") && { font: typeface }),
    layers,
    video:
      video === undefined
        ? null
        : {
            digest: yield* assetDigest(assets, video.src),
            offset: sourceAt(video, part.from),
            speed: video.speed ?? 1,
            samples: Array.from({ length: part.until - part.from }, (_, i) =>
              pictureAt(video, part.from + i),
            ),
          },
  };

  const key = yield* sha256(yield* encodeKey(canonicalJson(info)).pipe(Effect.orDie));

  return { key, part };
});
