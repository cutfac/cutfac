import { expect, test } from "bun:test";

import { defineScene, defineVideo } from "../src/core/composition.ts";
import type { MergeInput } from "../src/core/variantMerge.ts";
import {
  apply,
  filmOf,
  layerOf,
  merged,
  sceneAt,
  sceneById,
  summerFilm,
  textOf,
} from "./variantMergeSupport.ts";

test("summer diary takes the variant's scene-05 layers in range and keeps the current scene-09 edit", () => {
  const base = summerFilm();

  const variant = apply(
    apply(base, {
      kind: "text",
      sceneId: "scene-05",
      layerId: "title",
      range: { from: 360, until: 450 },
      text: "시안 제목",
    }),
    {
      kind: "move",
      sceneId: "scene-05",
      layerId: "rule",
      range: { from: 360, until: 450 },
      dx: 12,
      dy: 18,
    },
  );

  const current = apply(base, {
    kind: "text",
    sceneId: "scene-09",
    layerId: "title",
    range: { from: 720, until: 810 },
    text: "현재 제목",
  });

  const result = merged({ base, current, variant, range: { from: 360, until: 450 } });

  const expected = defineVideo({
    ...current,
    scenes: current.scenes.map((scene) =>
      scene.id === "scene-05" ? sceneById(variant, "scene-05") : scene,
    ),
  });

  expect(result.film).toEqual(expected);
  expect(textOf(sceneById(result.film, "scene-05"), "title")).toBe("시안 제목");
  expect(textOf(sceneById(result.film, "scene-09"), "title")).toBe("현재 제목");
  expect(result.items).toEqual([]);
  expect(result.taken).toBe(2);
  expect(result.outside).toBe(0);
});

test("both changing the same title conflicts, honors theirs, and still takes the other variant layer", () => {
  const base = summerFilm();

  const current = apply(base, {
    kind: "text",
    sceneId: "scene-05",
    layerId: "title",
    range: { from: 360, until: 450 },
    text: "현재 제목",
  });

  const variant = apply(
    apply(base, {
      kind: "text",
      sceneId: "scene-05",
      layerId: "title",
      range: { from: 360, until: 450 },
      text: "시안 제목",
    }),
    {
      kind: "move",
      sceneId: "scene-05",
      layerId: "rule",
      range: { from: 360, until: 450 },
      dx: 12,
      dy: 18,
    },
  );

  const input: MergeInput = { base, current, variant, range: { from: 360, until: 450 } };

  const mineMerge = merged(input);
  const conflict = mineMerge.items[0];
  const mineScene = sceneAt(mineMerge.film, 4);

  expect(mineMerge.items).toHaveLength(1);
  expect(conflict).toMatchObject({
    kind: "conflict",
    part: "layer",
    scene: "scene-05",
    layer: { id: "title", kind: "text", mine: "현재 제목", theirs: "시안 제목" },
    mine: { from: 360, until: 450 },
    theirs: { from: 360, until: 450 },
    choice: "mine",
  });
  expect(mineScene.id).toBe("scene-05");
  expect(textOf(mineScene, "title")).toBe("현재 제목");
  expect(layerOf(mineScene, "rule")).toEqual(layerOf(sceneById(variant, "scene-05"), "rule"));
  expect(mineMerge.taken).toBe(1);
  expect(mineMerge.outside).toBe(0);
  expect(mineMerge.changes).toEqual([{ from: 360, until: 450 }]);

  const id = conflict?.id ?? "";
  const theirsMerge = merged({ ...input, choices: { [id]: "theirs" } });

  expect(theirsMerge.items[0]?.choice).toBe("theirs");
  expect(theirsMerge.taken).toBe(2);
  expect(theirsMerge.film).toEqual(variant);
});

test("variant edits outside the range are not taken and count as outside even when current also changed them", () => {
  const base = summerFilm();

  const variant = apply(
    apply(base, {
      kind: "text",
      sceneId: "scene-02",
      layerId: "title",
      range: { from: 90, until: 180 },
      text: "시안 둘",
    }),
    {
      kind: "move",
      sceneId: "scene-02",
      layerId: "rule",
      range: { from: 90, until: 180 },
      dx: 12,
      dy: 18,
    },
  );

  const current = apply(base, {
    kind: "text",
    sceneId: "scene-02",
    layerId: "title",
    range: { from: 90, until: 180 },
    text: "현재 둘",
  });

  const result = merged({ base, current, variant, range: { from: 360, until: 450 } });

  expect(result.film).toEqual(current);
  expect(result.items).toEqual([]);
  expect(result.taken).toBe(0);
  expect(result.outside).toBe(2);
  expect(result.changes).toEqual([]);
});

test("a scene layer edit that crosses the range boundary is an edge item, kept by default and taken with theirs", () => {
  const base = summerFilm();

  const variant = apply(base, {
    kind: "text",
    sceneId: "scene-05",
    layerId: "title",
    range: { from: 360, until: 450 },
    text: "시안 제목",
  });

  const input: MergeInput = {
    base,
    current: base,
    variant,
    range: { from: 360, until: 405 },
  };

  const mineMerge = merged(input);
  const item = mineMerge.items[0];

  expect(mineMerge.items).toHaveLength(1);
  expect(item).toMatchObject({
    kind: "edge",
    part: "layer",
    scene: "scene-05",
    layer: { id: "title", kind: "text", mine: "자막을 바꿔봐", theirs: "시안 제목" },
    mine: { from: 360, until: 450 },
    theirs: { from: 360, until: 450 },
    choice: "mine",
  });
  expect(mineMerge.film).toEqual(base);
  expect(mineMerge.taken).toBe(0);
  expect(mineMerge.outside).toBe(0);

  const theirsMerge = merged({ ...input, choices: { [item?.id ?? ""]: "theirs" } });

  expect(theirsMerge.items[0]?.choice).toBe("theirs");
  expect(theirsMerge.taken).toBe(1);
  expect(sceneById(theirsMerge.film, "scene-05")).toEqual(sceneById(variant, "scene-05"));
});

test("a music change outside a full-film range is an edge item", () => {
  const scene = defineScene({ id: "only", frames: 90, background: "#101f3b", layers: [] });
  const base = filmOf([scene], { src: "references/score.m4a", volume: 0.5 });
  const variant = filmOf([scene], { src: "references/score.m4a", volume: 0.8 });
  const input: MergeInput = { base, current: base, variant, range: { from: 0, until: 45 } };
  const mineMerge = merged(input);
  const item = mineMerge.items[0];

  expect(mineMerge.items).toHaveLength(1);
  expect(item).toMatchObject({
    kind: "edge",
    part: "music",
    mine: { from: 0, until: 90 },
    theirs: { from: 0, until: 90 },
    choice: "mine",
  });
  expect(item?.layer).toBeUndefined();
  expect(mineMerge.film).toEqual(base);
  expect(mineMerge.taken).toBe(0);
  expect(mineMerge.outside).toBe(0);

  const theirsMerge = merged({ ...input, choices: { [item?.id ?? ""]: "theirs" } });

  expect(theirsMerge.items[0]?.choice).toBe("theirs");
  expect(theirsMerge.taken).toBe(1);
  expect(theirsMerge.film).toEqual(variant);
});

const titleScene = (id: string, text: string) =>
  defineScene({
    id,
    frames: 90,
    background: "#101f3b",
    layers: [{ id: "title", kind: "text", text, size: 40, color: "#ffffff", x: 540, y: 900 }],
  });

test("merging keeps the current film when the version matches it, takes the whole version on a full range, and keeps the current outside the range", () => {
  const base = filmOf([titleScene("s1", "one"), titleScene("s2", "two")]);

  let currentA = apply(base, {
    kind: "text",
    sceneId: "s2",
    layerId: "title",
    range: { from: 90, until: 180 },
    text: "CUR2",
  });

  currentA = apply(currentA, { kind: "split", at: 45 });

  const sameCurrent = merged({
    base,
    current: currentA,
    variant: currentA,
    range: { from: 0, until: 90 },
  });

  expect(sameCurrent.film).toEqual(currentA);
  expect(sameCurrent.items).toEqual([]);

  const variantB = apply(apply(base, { kind: "split", at: 45 }), {
    kind: "text",
    sceneId: "s2",
    layerId: "title",
    range: { from: 90, until: 180 },
    text: "VAR2",
  });

  const fullB = merged({
    base,
    current: base,
    variant: variantB,
    range: { from: 0, until: 180 },
  });

  expect(fullB.film).toEqual(variantB);
  expect(fullB.film.scenes.map((scene) => scene.id)).toEqual(["s1", "s1-2", "s2"]);
  expect(fullB.taken).toBe(2);
  expect(fullB.outside).toBe(0);
  expect(fullB.items).toEqual([]);

  const currentC = apply(base, {
    kind: "text",
    sceneId: "s2",
    layerId: "title",
    range: { from: 90, until: 180 },
    text: "CUR2",
  });

  const variantC = apply(base, {
    kind: "text",
    sceneId: "s1",
    layerId: "title",
    range: { from: 0, until: 90 },
    text: "VAR1",
  });

  const partialC = merged({
    base,
    current: currentC,
    variant: variantC,
    range: { from: 0, until: 90 },
  });

  expect(partialC.film).toEqual(filmOf([sceneById(variantC, "s1"), sceneById(currentC, "s2")]));
  expect(partialC.items).toEqual([]);
});

test("edits from a version merge the same as applying them directly over a retimed current film", () => {
  const base = summerFilm();

  const variantFirst = apply(
    apply(base, {
      kind: "text",
      sceneId: "scene-05",
      layerId: "title",
      range: { from: 360, until: 450 },
      text: "시안 제목",
    }),
    {
      kind: "move",
      sceneId: "scene-05",
      layerId: "rule",
      range: { from: 360, until: 450 },
      dx: 12,
      dy: 18,
    },
  );

  let currentFirst = apply(base, {
    kind: "text",
    sceneId: "scene-02",
    layerId: "title",
    range: { from: 90, until: 180 },
    text: "현재 둘",
  });

  currentFirst = apply(currentFirst, { kind: "speed", rate: 2, range: { from: 630, until: 720 } });

  const mergedFirst = merged({
    base,
    current: currentFirst,
    variant: variantFirst,
    range: { from: 360, until: 450 },
  });

  const expectedFirst = apply(
    apply(currentFirst, {
      kind: "text",
      sceneId: "scene-05",
      layerId: "title",
      range: { from: 360, until: 450 },
      text: "시안 제목",
    }),
    {
      kind: "move",
      sceneId: "scene-05",
      layerId: "rule",
      range: { from: 360, until: 450 },
      dx: 12,
      dy: 18,
    },
  );

  expect(mergedFirst.film).toEqual(expectedFirst);
  expect(mergedFirst.items).toEqual([]);
  expect(mergedFirst.taken).toBe(2);

  const variantSecond = apply(base, {
    kind: "text",
    sceneId: "scene-07",
    layerId: "title",
    range: { from: 540, until: 630 },
    text: "시안 일곱",
  });

  let currentSecond = apply(base, {
    kind: "text",
    sceneId: "scene-09",
    layerId: "title",
    range: { from: 720, until: 810 },
    text: "현재 아홉",
  });

  currentSecond = apply(currentSecond, { kind: "speed", rate: 2, range: { from: 0, until: 90 } });

  const mergedSecond = merged({
    base,
    current: currentSecond,
    variant: variantSecond,
    range: { from: 495, until: 585 },
  });

  const expectedSecond = apply(currentSecond, {
    kind: "text",
    sceneId: "scene-07",
    layerId: "title",
    range: { from: 495, until: 585 },
    text: "시안 일곱",
  });

  expect(mergedSecond.film).toEqual(expectedSecond);
  expect(mergedSecond.items).toEqual([]);
  expect(mergedSecond.taken).toBe(1);
});
