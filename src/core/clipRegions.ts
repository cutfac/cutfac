import { Option } from "effect";

import { layerBounds, placement, timeline, type Composition } from "./composition.ts";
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
    const b = layerBounds(layer, span, index, film.width);

    return [
      {
        sceneId: scene.id,
        layerId: layer.id,
        origin: layer.originId ?? layer.id,
        kind: layer.kind,
        x: b.x / film.width,
        y: b.y / film.height,
        w: b.width / film.width,
        h: b.height / film.height,
      },
    ];
  });
}

export function layersIn(film: Composition, region: Region, frame: number) {
  return visible(film, frame).filter(
    (box) =>
      box.x < region.x + region.w &&
      box.y < region.y + region.h &&
      box.x + box.w > region.x &&
      box.y + box.h > region.y,
  );
}

export function focusLayer(
  film: Composition,
  region: Partial<Region>,
  frame: number,
): Option.Option<Focus> {
  const { x, y, w, h, at } = region;

  if (x === undefined || y === undefined || w === undefined || h === undefined || at === undefined)
    return Option.none();
  const [box, other] = layersIn(film, { x, y, w, h, at }, frame);

  if (box === undefined || other !== undefined) return Option.none();

  return Option.some({
    id: box.origin,
    kind: box.kind,
    x: (x - box.x) / box.w,
    y: (y - box.y) / box.h,
    w: w / box.w,
    h: h / box.h,
  });
}

export function followLayer(film: Composition, layer: Focus, frame: number) {
  const [box, other] = visible(film, frame).filter(
    (l) => l.origin === layer.id && l.kind === layer.kind,
  );

  if (box === undefined || other !== undefined) return Option.none();
  const left = box.x + layer.x * box.w;
  const top = box.y + layer.y * box.h;
  const x = Math.max(0, left);
  const y = Math.max(0, top);
  const w = Math.min(1, left + layer.w * box.w) - x;
  const h = Math.min(1, top + layer.h * box.h) - y;

  return w > 0 && h > 0 ? Option.some({ x, y, w, h }) : Option.none();
}
