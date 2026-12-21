import { Option } from "effect";

import { frameAt } from "../../../src/core/composition.ts";
import { onFramePainted, paintedFrame } from "./frame-paint.ts";
import type { Player } from "./player.ts";

interface FrameSize {
  width: number;
  height: number;
}

const JPEG_QUALITY = 0.8;

const SHORT_SIDE = 540;

const LONG_SIDE = 960;

const PAINT_WAIT_MS = 300;

const canvases = new WeakMap<Player, { canvas: HTMLCanvasElement }>();

export function registerFrameCanvas(player: Player, canvas: HTMLCanvasElement): () => void {
  const entry = { canvas };

  canvases.set(player, entry);

  return () => {
    if (canvases.get(player) === entry) canvases.delete(player);
  };
}

export function frameSize(width: number, height: number): FrameSize {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
    return { width: 0, height: 0 };

  const portrait = height > width;

  const maxWidth = portrait ? SHORT_SIDE : LONG_SIDE;

  const maxHeight = portrait ? LONG_SIDE : SHORT_SIDE;

  const scale = Math.min(1, maxWidth / width, maxHeight / height);

  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function paintedAtPlayer(player: Player, source: HTMLCanvasElement): boolean {
  const paint = paintedFrame(player);

  if (!paint || paint.canvas !== source) return false;

  return Math.abs(frameAt(paint.fps, player.position) - paint.index) <= 1;
}

function waitForPaint(player: Player, source: HTMLCanvasElement): Promise<boolean> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    let unsubscribe: (() => void) | undefined;

    const settle = (value: boolean) => {
      if (timer !== undefined) clearTimeout(timer);

      unsubscribe?.();
      resolve(value);
    };

    unsubscribe = onFramePainted(player, () => {
      if (paintedAtPlayer(player, source)) settle(true);
    });
    timer = setTimeout(() => settle(false), PAINT_WAIT_MS);
  });
}

export async function captureFrame(player: Player): Promise<Option.Option<Blob>> {
  try {
    const source = canvases.get(player)?.canvas;

    if (!source || source.width <= 0 || source.height <= 0) return Option.none();

    const { width, height } = frameSize(source.width, source.height);

    if (width === 0 || height === 0) return Option.none();

    if (!paintedAtPlayer(player, source) && !(await waitForPaint(player, source)))
      return Option.none();

    if (canvases.get(player)?.canvas !== source) return Option.none();

    if (typeof OffscreenCanvas !== "undefined") {
      const target = new OffscreenCanvas(width, height);

      const ctx = target.getContext("2d", { alpha: false });

      if (!ctx) return Option.none();

      ctx.drawImage(source, 0, 0, width, height);

      const blob = await target.convertToBlob({ type: "image/jpeg", quality: JPEG_QUALITY });

      return Option.some(blob);
    }

    if (typeof document === "undefined") return Option.none();

    const target = document.createElement("canvas");

    target.width = width;
    target.height = height;

    const ctx = target.getContext("2d", { alpha: false });

    if (!ctx) return Option.none();

    ctx.drawImage(source, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) =>
      target.toBlob(resolve, "image/jpeg", JPEG_QUALITY),
    );

    return blob ? Option.some(blob) : Option.none();
  } catch {
    return Option.none();
  }
}
