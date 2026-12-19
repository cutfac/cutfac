import type { ShotCheck } from "../../../src/core/styleCheckSchema.ts";

type LayerCheck = ShotCheck["layers"][number];

type Box = LayerCheck["planned"];

export interface OutlineBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface LayerOutlines {
  readonly style: readonly OutlineBox[];
  readonly video: readonly OutlineBox[];
}

const outline = (
  box: Box,
  frame: { readonly width: number; readonly height: number },
): OutlineBox => ({
  left: (box.x - box.width / 2) / frame.width,
  top: (box.y - box.height / 2) / frame.height,
  width: box.width / frame.width,
  height: box.height / frame.height,
});

/** Normalised outlines of every flagged layer, for the style frame and the video frame. */
export function layerOutlines(
  check: ShotCheck | undefined,
  frame: { readonly width: number; readonly height: number },
): LayerOutlines {
  if (check === undefined || frame.width <= 0 || frame.height <= 0) return { style: [], video: [] };

  const flagged = check.layers.filter((layer) => layer.issues.length > 0);

  return {
    style: flagged.map((layer) => outline(layer.planned, frame)),
    video: flagged.flatMap((layer) =>
      layer.actual === undefined ? [] : [outline(layer.actual, frame)],
    ),
  };
}

/** Whether the playhead is within half a frame of the checked frame's time. */
export function isOnCheckedFrame(
  time: number,
  checked: number | undefined,
  fps: { readonly num: number; readonly den: number },
): boolean {
  if (checked === undefined) return false;

  return Math.abs(time - checked) <= fps.den / fps.num / 2;
}
