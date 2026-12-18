import {
  captionKey,
  layerBounds,
  placement,
  textHeight,
  timeline,
  type Shot,
  type Visual,
} from "../../../src/core/composition.ts";
import { apiUrl } from "../api/client.ts";
import { sourceUrl, type LiveFilm } from "./composition-clip.ts";
import type { PaintRequest } from "./composition-images.ts";

function request(doc: LiveFilm, layer: Visual): PaintRequest | undefined {
  if (layer.kind === "box") return;

  if (layer.kind === "image") {
    const url = sourceUrl(doc, layer.src);

    return { key: url, url, width: layer.width, height: layer.height };
  }

  return {
    key: captionKey(layer, doc.film.width),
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

export interface PreparedShot extends Shot {
  layers: PaintLayer[];
}

export function plan(
  doc: LiveFilm,
  scaleLimit: number,
  budget: number,
  previous?: readonly PreparedShot[],
): PreparedShot[] {
  return timeline(doc.film).map((shot, i) => {
    const known = previous?.[i];

    if (known?.scene === shot.scene && known.from === shot.from) return known;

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

    return { ...shot, layers };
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
