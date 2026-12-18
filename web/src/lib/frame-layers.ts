import { Option } from "effect";

import type { Box } from "./box.ts";

const SIDE = 64;

const sample = Option.liftThrowable((frame: HTMLElement, region: Box) => {
  const canvas = frame.ownerDocument.createElement("canvas");
  canvas.width = SIDE;
  canvas.height = SIDE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  if (!ctx) return "";
  const bounds = frame.getBoundingClientRect();
  const sx = SIDE / (bounds.width * region.w);
  const sy = SIDE / (bounds.height * region.h);
  const x = bounds.left + region.x * bounds.width;
  const y = bounds.top + region.y * bounds.height;
  const images = frame.querySelectorAll<SVGImageElement>("image[data-layer]");
  const selected: string[] = [];
  const covered = new Uint8Array(SIDE * SIDE);

  for (const image of Array.from(images).toReversed()) {
    const rect = image.getBoundingClientRect();
    ctx.clearRect(0, 0, SIDE, SIDE);
    ctx.drawImage(image, (rect.x - x) * sx, (rect.y - y) * sy, rect.width * sx, rect.height * sy);
    const pixels = ctx.getImageData(0, 0, SIDE, SIDE).data;
    let visible = false;
    let solid = true;

    for (let i = 0; i < covered.length; i++) {
      if (covered[i]) continue;
      const alpha = pixels[i * 4 + 3]!;

      if (alpha > 16) visible = true;

      if (alpha >= 240) covered[i] = 1;
      else solid = false;
    }

    if (visible && (!solid || !selected.length)) selected.push(image.dataset.layer!);

    if (solid) break;
  }

  return selected.join(" ");
});

export function layersInRegion(frame: HTMLElement, region: Box) {
  return Option.getOrElse(sample(frame, region), () => "");
}
