import type { Shot } from "../../../src/core/composition.ts";
import type { PaintRequest } from "./composition-images.ts";
import type { PaintLayer, PreparedShot } from "./composition-paint.ts";

export interface PaintWindow {
  shot: Shot;
  next: Shot | undefined;
  from: number;
  until: number;
  layers: PaintLayer[];
  keys: string[];
}

export interface PlannedWindow {
  window: PaintWindow;
  requests: PaintRequest[];
  visible: Set<string>;
}

export function planPaintWindow(
  shot: PreparedShot,
  next: PreparedShot | undefined,
  frame: number,
  poster: boolean,
): PlannedWindow {
  const layers: PaintLayer[] = [];
  const requests: PaintRequest[] = [];
  const future: PaintRequest[] = [];
  const past: PaintRequest[] = [];
  let from = 0;
  let until = shot.scene.frames;

  for (const entry of shot.layers) {
    const span = entry.span;

    if (span.from > frame) {
      until = Math.min(until, span.from);

      if (entry.asset) future.push(entry.asset);
    } else if (span.until <= frame) {
      from = Math.max(from, span.until);

      if (entry.asset) past.push(entry.asset);
    } else {
      from = Math.max(from, span.from);
      until = Math.min(until, span.until);
      layers.push(entry);

      if (entry.asset) requests.push(entry.asset);
    }
  }

  const visible = new Set(requests.map((request) => request.key));

  if (!poster) {
    requests.push(...future);

    if (next) for (const entry of next.layers) if (entry.asset) requests.push(entry.asset);
    requests.push(...past.toReversed());
  }

  return {
    window: { shot, next, layers, from, until, keys: [...visible] },
    requests,
    visible,
  };
}
