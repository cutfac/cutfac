import { Equal } from "effect";

import {
  captionKey,
  layerBounds,
  layerSources,
  placement,
  textHeight,
  timeline,
  type Scene,
  type Shot,
  type Visual,
} from "../../../src/core/composition.ts";
import { apiUrl } from "../api/client.ts";
import { sourceUrl, type LiveFilm } from "./composition-clip.ts";
import type { PaintRequest } from "./composition-images.ts";

function request(doc: LiveFilm, layer: Visual): PaintRequest | undefined {
  if (layer.kind === "box" || layer.kind === "scene3d") return;

  if (layer.kind === "image") {
    const url = sourceUrl(doc, layer.src);

    const preserveAspect = layer.fit === "cover" || layer.fit === "contain";

    return {
      key: preserveAspect ? `${url}:natural` : url,
      url,
      width: layer.width,
      height: layer.height,
      preserveAspect,
    };
  }

  const key = captionKey(layer, doc.film.width);

  return {
    key,
    blobKey: key,
    url: apiUrl("/api/item/caption"),
    body: JSON.stringify({ caption: layer, width: doc.film.width }),
    width: doc.film.width,
    height: textHeight(layer),
  };
}

export interface PaintLayer {
  asset: PaintRequest | undefined;
  layer: Visual;
  span: ReturnType<typeof placement>;
}

interface PaintBasis {
  readonly dir: string;
  readonly width: number;
  readonly scaleLimit: number;
  readonly budget: number;
  readonly stamps: readonly (readonly [string, string | undefined])[];
}

export interface PreparedShot extends Shot {
  layers: PaintLayer[];
  readonly basis: PaintBasis;
}

export function sceneStamps(doc: LiveFilm, scene: Scene): PaintBasis["stamps"] {
  const paths = new Set<string>();

  if (scene.video) paths.add(scene.video.src);

  if (scene.audio) paths.add(scene.audio.src);

  if (scene.clipAudio) paths.add(scene.clipAudio.src);

  for (const layer of scene.layers) for (const path of layerSources(layer)) paths.add(path);

  return [...paths].map((path) => [path, doc.assets[path]] as const);
}

function reusable(
  doc: LiveFilm,
  shot: Shot,
  known: PreparedShot | undefined,
  scaleLimit: number,
  budget: number,
) {
  if (!known) return false;
  const { basis } = known;

  if (
    basis.dir !== doc.dir ||
    basis.width !== doc.film.width ||
    basis.scaleLimit !== scaleLimit ||
    basis.budget !== budget
  )
    return false;

  if (!Equal.equals(known.scene, shot.scene)) return false;

  return basis.stamps.every(([path, stamp]) => doc.assets[path] === stamp);
}

export function plan(
  doc: LiveFilm,
  scaleLimit: number,
  budget: number,
  previous?: readonly PreparedShot[],
): PreparedShot[] {
  const knownById = new Map(previous?.map((shot) => [shot.scene.id, shot]));

  return timeline(doc.film).map((shot) => {
    const known = knownById.get(shot.scene.id);

    if (known && reusable(doc, shot, known, scaleLimit, budget))
      return known.from === shot.from && known.until === shot.until
        ? known
        : { ...known, from: shot.from, until: shot.until };

    const layers = shot.scene.layers.map((layer): PaintLayer => ({
      asset: request(doc, layer),
      layer,
      span: placement(layer, shot.scene.frames),
    }));

    const weight = layers.reduce(
      (sum, { asset }) => sum + (asset ? asset.width * asset.height * 4 : 0),
      0,
    );

    const scale = Math.min(scaleLimit, Math.sqrt(budget / weight));

    for (const { asset } of layers) {
      if (!asset) continue;
      asset.width = Math.max(1, Math.floor(asset.width * scale));
      asset.height = Math.max(1, Math.floor(asset.height * scale));
      asset.key += `:${asset.width}x${asset.height}`;
    }

    return {
      ...shot,
      layers,
      basis: {
        dir: doc.dir,
        width: doc.film.width,
        scaleLimit,
        budget,
        stamps: sceneStamps(doc, shot.scene),
      },
    };
  });
}

export function cover(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | VideoFrame,
  width: number,
  height: number,
) {
  const sw = "videoWidth" in source ? source.videoWidth : source.displayWidth;
  const sh = "videoHeight" in source ? source.videoHeight : source.displayHeight;
  const scale = Math.max(width / sw, height / sh);
  const w = sw * scale;
  const h = sh * scale;
  ctx.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
}

export function drawLayer(
  ctx: CanvasRenderingContext2D,
  entry: PaintLayer,
  frame: number,
  width: number,
  bitmap: ImageBitmap | undefined,
) {
  const { layer, span } = entry;
  const { x, y, width: w, height: h } = layerBounds(layer, span, frame, width);
  ctx.globalAlpha = layer.opacity ?? 1;

  if (layer.kind === "box") {
    ctx.fillStyle = layer.color;
    ctx.fillRect(x, y, w, h);
  } else if (bitmap) {
    ctx.drawImage(bitmap, x, y, w, h);
  }

  ctx.globalAlpha = 1;
}
