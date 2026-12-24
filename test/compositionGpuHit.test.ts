import { expect, test } from "bun:test";

import type { Visual } from "../src/core/composition.ts";
import { hitCaption } from "../web/src/lib/caption-edit.ts";
import type { LiveFilm } from "../web/src/lib/composition-preview.ts";
import { hitGraphic, resizeDelta } from "../web/src/lib/layer-hit.ts";

function doc(...layers: Visual[]): LiveFilm {
  return {
    id: "demo",
    dir: "items/demo",
    revision: "one",
    changes: [],
    assets: {},
    published: false,
    film: {
      version: 1,
      output: "demo.mp4",
      width: 320,
      height: 180,
      fps: { num: 30, den: 1 },
      scenes: [{ id: "intro", frames: 31, background: "#000000", layers }],
    },
  };
}

test("picking follows an animated panel around its top-left pivot, leaving the old area free", () => {
  const live = doc({
    kind: "scene3d",
    id: "panel",
    camera: { fov: 45, position: [0, 0, 5], target: [0, 0, 0] },
    objects: [{ kind: "glb", id: "toy", src: "toy.glb" }],
    x: 140,
    y: 50,
    width: 80,
    height: 20,
    anchorX: 0,
    anchorY: 0,
    toRotation: 180,
    toScaleX: 2,
  });

  expect(hitGraphic(live, 90 / 320, 145 / 180, 0.5)?.layer.id).toBe("panel");
  expect(hitGraphic(live, 140 / 320, 50 / 180, 0.5)).toBeUndefined();
});

test("resizing accounts for the pivot moving with the dimensions of a center-positioned layer", () => {
  const live = doc({
    kind: "image",
    id: "photo",
    src: "photo.png",
    x: 140,
    y: 50,
    width: 80,
    height: 20,
    anchorX: 0,
    anchorY: 0,
    rotation: 90,
    scaleX: 2,
  });

  const { bounds } = hitGraphic(live, 90 / 320, 100 / 180, 0)!;
  // Growing by 20 x 8 moves the pivot (-10, -4) and the rotated corner another (-8, 40).
  expect(resizeDelta(bounds, -18, 36)).toEqual({ x: 10, y: 4 });
});

test("a turned title picks along its vertical strip while plain titles still pick across the row", () => {
  const title = {
    kind: "text",
    id: "title",
    x: 40,
    y: 90,
    color: "#ffffff",
    size: 16,
    text: "Hi",
  } as const;

  const { film } = doc({ ...title, rotation: 90 });
  expect(hitCaption(film, 40 / 320, 0.1, 0)?.caption.id).toBe("title");
  expect(hitCaption(film, 0.9, 0.5, 0)).toBeUndefined();
  expect(hitCaption(doc(title).film, 0.9, 0.5, 0)?.caption.id).toBe("title");
});
