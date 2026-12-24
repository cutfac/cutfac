import { Option } from "effect";

import {
  frameAt,
  layerTransform,
  placement,
  timeline,
  totalFrames,
  type Composition,
} from "../../../src/core/composition.ts";
import type { LiveFilm } from "./composition-preview.ts";
import { computeAffine2D } from "./gpu/gpu-math.ts";

type Panel = ReturnType<typeof layerTransform>;

function inverse(a: number, b: number, c: number, d: number, x: number, y: number) {
  const det = a * d - b * c;

  if (Math.abs(det) < 1e-9) return Option.none();

  return Option.some({ x: (d * x - c * y) / det, y: (a * y - b * x) / det });
}

export function containsPoint(panel: Panel, x: number, y: number) {
  const { a, b, c, d, tx, ty } = computeAffine2D(panel);
  const local = inverse(a, b, c, d, x - tx, y - ty);

  return Option.exists(
    local,
    (p) => p.x >= 0 && p.x < panel.width && p.y >= 0 && p.y < panel.height,
  );
}

export function resizeDelta(panel: Panel, dx: number, dy: number) {
  const { a, b, c, d } = computeAffine2D(panel);
  // A half-size change moves both the pivot and the corner relative to the pivot.
  const w = 2 * (1 - panel.anchorX);
  const h = 2 * (1 - panel.anchorY);
  const delta = inverse(1 - w + a * w, b * w, c * h, 1 - h + d * h, dx, dy);

  return Option.match(delta, {
    onSome: ({ x, y }) => ({ x: Math.round(x), y: Math.round(y) }),
    onNone: () => ({ x: 0, y: 0 }),
  });
}

export function graphicsAt(film: Composition, time: number) {
  const frame = Math.min(totalFrames(film) - 1, frameAt(film.fps, time));
  const shot = timeline(film).find((s) => s.until > frame);

  if (!shot) return [];
  const { scene, from } = shot;
  const index = frame - from;

  return scene.layers.toReversed().flatMap((layer) => {
    if (layer.kind === "text" || layer.opacity === 0) return [];
    const span = placement(layer, scene.frames);

    if (index < span.from || index >= span.until) return [];

    return [
      {
        sceneId: scene.id,
        layer,
        frame,
        range: { from: from + span.from, until: from + span.until },
        bounds: layerTransform(layer, span, index, film.width),
      },
    ];
  });
}

export function hitGraphic(doc: LiveFilm, x: number, y: number, time: number) {
  const { film } = doc;

  return graphicsAt(film, time).find(({ bounds }) =>
    containsPoint(bounds, x * film.width, y * film.height),
  );
}
