import { afterAll, beforeAll, expect, test } from "bun:test";

import { defineScene, defineVideo, type Visual } from "../src/core/composition.ts";
import type { LiveFilm } from "../web/src/lib/composition-clip.ts";
import { PREVIEW_BYTES } from "../web/src/lib/composition-images.ts";
import { posterKey } from "../web/src/lib/composition-poster.ts";

let plan: typeof import("../web/src/lib/composition-paint.ts").plan;

const { location } = globalThis;

beforeAll(async () => {
  // The API client reads its base once for the whole run: the one test/boardServer.ts gives it.
  const board = { search: "?api=http://cutfac.test" };
  Object.assign(globalThis, { location: board });
  plan = (await import("../web/src/lib/composition-paint.ts")).plan;
});

afterAll(() => {
  Object.assign(globalThis, { location });
});

function fixture(): LiveFilm {
  const scenes = Array.from({ length: 10 }, (_, index) => {
    const layers: Visual[] = [
      {
        kind: "box",
        id: "panel",
        x: 320 + index * 40,
        y: 720,
        width: 420,
        height: 240,
        color: index % 2 === 0 ? "#d5f857" : "#e34624",
      },
      {
        kind: "text",
        id: "title",
        x: 540,
        y: 1100,
        size: 96,
        color: "#f8f5ea",
        text: `장면 ${index + 1}`,
      },
    ];

    if (index === 4)
      layers.push({
        kind: "image",
        id: "sticker",
        x: 540,
        y: 400,
        width: 240,
        height: 240,
        src: "sticker.png",
      });

    return defineScene({
      id: `scene-${String(index + 1).padStart(2, "0")}`,
      frames: 90,
      background: index % 2 === 0 ? "#101f3b" : "#f8f5ea",
      layers,
    });
  });

  const film = defineVideo({
    version: 1,
    width: 1080,
    height: 1920,
    fps: { num: 30, den: 1 },
    output: "[9x16] Paint.mp4",
    scenes,
  });

  return {
    film,
    revision: "1",
    assets: { "sticker.png": "1" },
    changes: [],
    published: true,
    id: "paint",
    dir: "paint",
  };
}

function edited(doc: LiveFilm, x: number): LiveFilm {
  return {
    ...doc,
    film: {
      ...doc.film,
      scenes: doc.film.scenes.map((scene, index) =>
        index !== 3
          ? scene
          : {
              ...scene,
              layers: scene.layers.map((layer) =>
                layer.kind === "box" && layer.id === "panel" ? { ...layer, x } : layer,
              ),
            },
      ),
    },
  };
}

test("plan reuses untouched scenes after a local edit", () => {
  const doc = fixture();
  const previous = plan(doc, 1, PREVIEW_BYTES);
  const next = plan(edited(doc, 777), 1, PREVIEW_BYTES, previous);
  const reused = next.filter((shot, index) => shot === previous[index]).length;

  expect(next).toHaveLength(10);
  expect(reused).toBe(9);
  expect(next[3]).not.toBe(previous[3]);

  const panel = next[3]?.layers.find(({ layer }) => layer.kind === "box" && layer.id === "panel");

  expect(panel?.layer).toMatchObject({ kind: "box", id: "panel", x: 777 });
  expect(next).toEqual(plan(edited(doc, 777), 1, PREVIEW_BYTES));
});

test("plan reuses untouched scenes after the edit returns as JSON", () => {
  const doc = fixture();
  const previous = plan(doc, 1, PREVIEW_BYTES);
  const copy: LiveFilm = JSON.parse(JSON.stringify(edited(doc, 777)));
  const next = plan(copy, 1, PREVIEW_BYTES, previous);
  const reused = next.filter((shot, index) => shot === previous[index]).length;

  expect(next).toHaveLength(10);
  expect(reused).toBe(9);
  expect(next[3]).not.toBe(previous[3]);

  const panel = next[3]?.layers.find(({ layer }) => layer.kind === "box" && layer.id === "panel");

  expect(panel?.layer).toMatchObject({ kind: "box", id: "panel", x: 777 });
  expect(next).toEqual(plan(copy, 1, PREVIEW_BYTES));
});

test("plan reuses scene layers by id when inserted scenes shift later shots", () => {
  const doc = fixture();
  const previous = plan(doc, 1, PREVIEW_BYTES);

  const film = {
    ...doc.film,
    scenes: [
      ...doc.film.scenes.slice(0, 3),
      defineScene({ id: "scene-split-a", frames: 30, background: "#101f3b", layers: [] }),
      defineScene({ id: "scene-split-b", frames: 60, background: "#101f3b", layers: [] }),
      ...doc.film.scenes.slice(3),
    ],
  };

  const next: LiveFilm = JSON.parse(JSON.stringify({ ...doc, film }));
  const planned = plan(next, 1, PREVIEW_BYTES, previous);
  const previousLayers = new Set(previous.map((shot) => shot.layers));
  const reused = planned.filter((shot) => previousLayers.has(shot.layers)).length;

  expect(planned).toHaveLength(12);
  expect(reused).toBe(10);
  expect(planned).toEqual(plan(next, 1, PREVIEW_BYTES));
});

test("plan replans only the scene whose image asset stamp changed", () => {
  const doc = fixture();
  const previous = plan(doc, 1, PREVIEW_BYTES);
  const next: LiveFilm = JSON.parse(JSON.stringify({ ...doc, assets: { "sticker.png": "2" } }));
  const planned = plan(next, 1, PREVIEW_BYTES, previous);
  const reused = planned.filter((shot, index) => shot === previous[index]).length;

  expect(reused).toBe(9);
  expect(planned[4]).not.toBe(previous[4]);
  const image = planned[4]?.layers.find(({ layer }) => layer.kind === "image");
  expect(image?.asset?.url).toContain("/sticker.png?v=2");
  expect(planned).toEqual(plan(next, 1, PREVIEW_BYTES));
});

test("same-revision edits invalidate styled plans and posters without sharing stretched rasters", () => {
  const doc = { ...fixture(), editing: true };
  const previous = plan(doc, 1, PREVIEW_BYTES);

  const next = {
    ...doc,
    film: {
      ...doc.film,
      scenes: doc.film.scenes.map((scene, index) => {
        if (index === 0) return { ...scene, grade: { exposure: 1 } };

        if (index === 1)
          return { ...scene, layers: scene.layers.map((layer) => ({ ...layer, rotation: 15 })) };

        if (index !== 4) return scene;

        return {
          ...scene,
          layers: scene.layers.map((layer) =>
            layer.kind === "image" ? { ...layer, fit: "contain" as const } : layer,
          ),
        };
      }),
    },
  };

  const updated = plan(next, 1, PREVIEW_BYTES, previous);
  expect(updated[0]?.scene.grade).toEqual({ exposure: 1 });
  expect(updated[1]?.layers[0]?.layer.rotation).toBe(15);
  expect(updated[4]?.layers[2]?.asset?.key).not.toBe(previous[4]?.layers[2]?.asset?.key);
  expect(posterKey(next, updated, 0)).not.toBe(posterKey(doc, previous, 0));
});

test("model replacements invalidate their shots and posters without requesting a caption raster", () => {
  const original = fixture();

  const model: Visual = {
    kind: "scene3d",
    id: "toy",
    x: 100,
    y: 100,
    width: 200,
    height: 200,
    camera: { fov: 45, position: [0, 0, 5], target: [0, 0, 0] },
    objects: [{ kind: "glb", id: "toy", src: "toy.glb" }],
  };

  const doc = {
    ...original,
    assets: { "toy.glb": "one" },
    film: {
      ...original.film,
      scenes: original.film.scenes.map((scene, i) =>
        i === 0 ? { ...scene, layers: [model] } : scene,
      ),
    },
  };

  const previous = plan(doc, 1, PREVIEW_BYTES);
  const next = { ...doc, assets: { "toy.glb": "two" } };
  const updated = plan(next, 1, PREVIEW_BYTES, previous);
  expect(updated[0]?.layers[0]?.asset).toBeUndefined();
  expect(updated[0]).not.toBe(previous[0]);
  expect(updated[1]).toBe(previous[1]);
  expect(posterKey(next, updated, 0)).not.toBe(posterKey(doc, previous, 0));
});
