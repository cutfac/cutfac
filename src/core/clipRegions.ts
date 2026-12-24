import { Option } from "effect";

import { layerTransform, placement, timeline, type Composition } from "./composition.ts";
import type { SelectionAnchor } from "./compositionTime.ts";
import type { Region } from "./schema.ts";

type Focus = NonNullable<SelectionAnchor["layer"]>;

function visible(film: Composition, frame: number) {
  const shot = timeline(film).find((s) => s.until > frame);

  if (shot === undefined) return [];
  const index = frame - shot.from;
  const { scene } = shot;

  return scene.layers.toReversed().flatMap((layer) => {
    const span = placement(layer, scene.frames);

    if (layer.opacity === 0 || index < span.from || index >= span.until) return [];
    const b = layerTransform(layer, span, index, film.width);
    const width = b.width * b.scaleX;
    const height = b.height * b.scaleY;

    if (width === 0 || height === 0) return [];
    const cos = Math.cos(b.rotation);
    const sin = Math.sin(b.rotation);
    const dx = (0.5 - b.anchorX) * width;
    const dy = (0.5 - b.anchorY) * height;
    const cx = b.x + b.anchorX * b.width + cos * dx - sin * dy;
    const cy = b.y + b.anchorY * b.height + sin * dx + cos * dy;
    const w = Math.abs(cos) * width + Math.abs(sin) * height;
    const h = Math.abs(sin) * width + Math.abs(cos) * height;

    return [
      {
        sceneId: scene.id,
        layerId: layer.id,
        origin: layer.originId ?? layer.id,
        kind: layer.kind,
        x: (cx - w / 2) / film.width,
        y: (cy - h / 2) / film.height,
        w: w / film.width,
        h: h / film.height,
        cx,
        cy,
        width,
        height,
        cos,
        sin,
      },
    ];
  });
}

function hits(film: Composition, region: Region, frame: number) {
  const w = region.w * film.width;
  const h = region.h * film.height;

  return visible(film, frame).filter((box) => {
    const { cos, sin } = box;
    const dx = region.x * film.width + w / 2 - box.cx;
    const dy = region.y * film.height + h / 2 - box.cy;

    // Test separating axes of both the screen region and the rotated layer.
    return (
      2 * Math.abs(dx) < box.w * film.width + w &&
      2 * Math.abs(dy) < box.h * film.height + h &&
      2 * Math.abs(cos * dx + sin * dy) < box.width + Math.abs(cos) * w + Math.abs(sin) * h &&
      2 * Math.abs(cos * dy - sin * dx) < box.height + Math.abs(sin) * w + Math.abs(cos) * h
    );
  });
}

export function layersIn(film: Composition, region: Region, frame: number) {
  return hits(film, region, frame).map(({ sceneId, layerId, origin, kind, x, y, w, h }) => ({
    sceneId,
    layerId,
    origin,
    kind,
    x,
    y,
    w,
    h,
  }));
}

export function focusLayer(
  film: Composition,
  region: Partial<Region>,
  frame: number,
): Option.Option<Focus> {
  const { x, y, w, h, at } = region;

  if (x === undefined || y === undefined || w === undefined || h === undefined || at === undefined)
    return Option.none();
  const [box, other] = hits(film, { x, y, w, h, at }, frame);

  if (box === undefined || other !== undefined) return Option.none();
  const dx = x * film.width - box.cx;
  const dy = y * film.height - box.cy;
  const { cos, sin, width, height } = box;

  return Option.some({
    id: box.origin,
    kind: box.kind,
    x: 0.5 + (cos * dx + sin * dy) / width,
    y: 0.5 + (cos * dy - sin * dx) / height,
    w: (cos * w * film.width) / width,
    h: (cos * h * film.height) / height,
    ...(sin !== 0 && {
      widthY: (-sin * w * film.width) / height,
      heightX: (sin * h * film.height) / width,
    }),
  });
}

export function followLayer(film: Composition, layer: Focus, frame: number) {
  const [box, other] = visible(film, frame).filter(
    (l) => l.origin === layer.id && l.kind === layer.kind,
  );

  if (box === undefined || other !== undefined) return Option.none();
  const { cos, sin, width, height } = box;

  const corners = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ] as const;

  const points = corners.map(([u, v]) => {
    const dx = (layer.x - 0.5 + u * layer.w + v * (layer.heightX ?? 0)) * width;
    const dy = (layer.y - 0.5 + u * (layer.widthY ?? 0) + v * layer.h) * height;

    return {
      x: (box.cx + cos * dx - sin * dy) / film.width,
      y: (box.cy + sin * dx + cos * dy) / film.height,
    };
  });

  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.max(0, Math.min(...xs));
  const y = Math.max(0, Math.min(...ys));
  const w = Math.min(1, Math.max(...xs)) - x;
  const h = Math.min(1, Math.max(...ys)) - y;

  return w > 0 && h > 0 ? Option.some({ x, y, w, h }) : Option.none();
}
