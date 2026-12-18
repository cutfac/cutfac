import { type Composition, defineVideo, type Scene, type Visual } from "../src/core/composition.ts";
import type { StyleFrame } from "../src/core/styleFrame.ts";

export const styleSrc = (letter: string) => `history/compositions/assets/${letter.repeat(64)}.png`;

export const image = (
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  letter = "a",
): StyleFrame["layers"][number] => ({
  kind: "image",
  id,
  x,
  y,
  width,
  height,
  src: styleSrc(letter),
});

export const frame = (
  layers: ReadonlyArray<StyleFrame["layers"][number]>,
  width = 1080,
  height = 1920,
): StyleFrame => ({ width, height, background: "#101943", layers: [...layers] });

export interface Extra {
  readonly toX?: number;
  readonly toY?: number;
  readonly easing?: "linear" | "easeIn" | "easeOut" | "easeInOut";
  readonly from?: number;
  readonly until?: number;
  readonly opacity?: number;
  readonly originId?: string;
  readonly src?: string;
}

export const picture = (
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  extra: Extra = {},
): Visual => ({
  kind: "image",
  id,
  x,
  y,
  width,
  height,
  src: styleSrc("a"),
  ...extra,
});

export const block = (id: string, x: number, y: number, width: number, height: number): Visual => ({
  kind: "box",
  id,
  x,
  y,
  width,
  height,
  color: "#ffcc00",
});

export const film = (scenes: Scene[], width = 1080, height = 1920): Composition =>
  defineVideo({
    version: 1,
    output: "cut.mp4",
    width,
    height,
    fps: { num: 30, den: 1 },
    scenes,
  });

export const shot = (id: string, style: StyleFrame, seconds = 3) => ({
  id,
  seconds,
  sketch: "",
  visual: "Bread",
  line: "",
  purpose: "Beat",
  frame: style,
});
