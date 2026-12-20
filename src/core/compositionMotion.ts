import { layerBounds, placement, type Scene, type SceneFrame, type Visual } from "./composition.ts";
import type { FrameRate } from "./compositionTime.ts";
import { filterPath } from "./filterPath.ts";

export interface MotionStep {
  readonly frame: SceneFrame;
  readonly x: number;
  readonly y: number;
}

export interface LayerMotion {
  readonly x: number;
  readonly y: number;
  readonly steps: readonly MotionStep[];
}

export function layerMotion(
  layer: Visual,
  scene: Scene,
  from: SceneFrame,
  until: SceneFrame,
  canvasWidth: number,
): LayerMotion {
  const span = placement(layer, scene.frames);
  const first = Math.max(from, span.from);
  const last = Math.min(until, span.until);

  if (first >= last) {
    const at = layerBounds(layer, span, from, canvasWidth);

    return { x: at.x, y: at.y, steps: [] };
  }

  const start = layerBounds(layer, span, first, canvasWidth);
  const steps: MotionStep[] = [];

  for (let frame = first + 1; frame < last; frame++) {
    const at = layerBounds(layer, span, frame, canvasWidth);
    const previous = steps.at(-1) ?? start;

    if (at.x !== previous.x || at.y !== previous.y) steps.push({ frame, x: at.x, y: at.y });
  }

  return { x: start.x, y: start.y, steps };
}

export const overlayName = (index: number) => `overlay@l${index}`;

export function motionCommands(
  index: number,
  from: SceneFrame,
  steps: readonly MotionStep[],
  fps: FrameRate,
): readonly string[] {
  const target = overlayName(index);

  return steps.flatMap((step) => {
    const time = (((step.frame - from - 0.5) * fps.den) / fps.num).toFixed(6);

    return [`${time} ${target} x ${step.x}`, `${time} ${target} y ${step.y}`];
  });
}

export const sendcmdFilter = (path: string) => `sendcmd=f=${filterPath(path)}`;
