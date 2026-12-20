import { expect, test } from "bun:test";

import {
  FrameSurface,
  type SurfaceCanvas,
  type SurfaceContext,
  type SurfaceTarget,
} from "../web/src/lib/playback-surface.ts";

type DrawCall = readonly [unknown, number, number, number, number];

type FakeCanvas = SurfaceCanvas & { draws: DrawCall[]; transforms: number[][] };

function fakeTarget() {
  const draws: DrawCall[] = [];

  const target: SurfaceTarget = {
    drawImage(source, dx, dy, dw, dh) {
      draws.push([source, dx, dy, dw, dh]);
    },
  };

  return { target, draws };
}

function fakeFactory() {
  const created: FakeCanvas[] = [];

  const create = (width: number, height: number): SurfaceCanvas => {
    const draws: DrawCall[] = [];
    const transforms: number[][] = [];

    const context: SurfaceContext = {
      setTransform(a, b, c, d, e, f) {
        transforms.push([a, b, c, d, e, f]);
      },
      drawImage(source, dx, dy, dw, dh) {
        draws.push([source, dx, dy, dw, dh]);
      },
    };

    const canvas: FakeCanvas = {
      width,
      height,
      image: image(),
      draws,
      transforms,
      getContext(type, options) {
        return type === "2d" && options.alpha === false ? context : null;
      },
    };

    created.push(canvas);

    return canvas;
  };

  return { create, created };
}

// SAFETY: the fake target only compares the source identity and never draws it.
const image = () => ({}) as CanvasImageSource;

// SAFETY: FrameSurface reads only displayWidth and displayHeight from its frame source.
const frame = (displayWidth = 1080, displayHeight = 1920) =>
  ({ displayWidth, displayHeight }) as VideoFrame;

test("a decoded frame is staged through one reusable canvas and the staging canvas is drawn", () => {
  const { target, draws } = fakeTarget();
  const { create, created } = fakeFactory();
  const surface = new FrameSurface(create);
  const first = frame();
  const second = frame();

  surface.draw(target, first, 1080, 1920, 540, 960);
  surface.draw(target, second, 1080, 1920, 540, 960);

  expect(created).toHaveLength(1);
  const staging = created[0];

  expect(staging?.draws).toEqual([
    [first, 0, 0, 1080, 1920],
    [second, 0, 0, 1080, 1920],
  ]);
  expect(staging?.transforms).toEqual([
    [0.5, 0, 0, 0.5, 0, 0],
    [0.5, 0, 0, 0.5, 0, 0],
  ]);
  expect(draws).toEqual([
    [staging?.image, 0, 0, 1080, 1920],
    [staging?.image, 0, 0, 1080, 1920],
  ]);
});

test("a staged frame covers the film area and rebuilds when the canvas size changes", () => {
  const { target, draws } = fakeTarget();
  const { create, created } = fakeFactory();
  const surface = new FrameSurface(create);
  const source = frame(1920, 1080);

  surface.draw(target, source, 1080, 1920, 540, 960);
  surface.draw(target, source, 1080, 1920, 1080, 1920);

  expect(created).toHaveLength(2);
  expect(created[0]?.draws[0]?.[1]).toBeCloseTo((1080 - 1920 * (1920 / 1080)) / 2);
  expect(created[0]?.draws[0]?.[4]).toBeCloseTo(1920);
  expect(created[1]?.transforms).toEqual([[1, 0, 0, 1, 0, 0]]);
  expect(draws).toHaveLength(2);
});

test("without an offscreen canvas the frame is drawn directly with cover geometry", () => {
  const { target, draws } = fakeTarget();
  const surface = new FrameSurface(() => undefined);
  const source = frame();

  surface.draw(target, source, 1080, 1920, 540, 960);

  expect(draws).toEqual([[source, 0, 0, 1080, 1920]]);
});
