import type { FrameRate } from "../../../src/core/compositionTime.ts";
import type { Player } from "./player.ts";

export interface PaintedFrame {
  readonly canvas: HTMLCanvasElement;
  readonly index: number;
  readonly fps: FrameRate;
}

type Listener = () => void;

const painted = new WeakMap<Player, PaintedFrame>();

const listeners = new WeakMap<Player, Set<Listener>>();

export function noteFramePainted(
  player: Player,
  canvas: HTMLCanvasElement,
  index: number,
  fps: FrameRate,
): void {
  painted.set(player, { canvas, index, fps });

  for (const listener of listeners.get(player) ?? []) listener();
}

export function clearFramePainted(player: Player, canvas: HTMLCanvasElement): void {
  if (painted.get(player)?.canvas === canvas) painted.delete(player);
}

export function paintedFrame(player: Player): PaintedFrame | undefined {
  return painted.get(player);
}

export function onFramePainted(player: Player, listener: Listener): () => void {
  const set = listeners.get(player) ?? new Set<Listener>();

  set.add(listener);
  listeners.set(player, set);

  return () => {
    set.delete(listener);

    if (set.size === 0) listeners.delete(player);
  };
}
