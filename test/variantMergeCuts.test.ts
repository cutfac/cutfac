import { expect, test } from "bun:test";

import { defineScene } from "../src/core/composition.ts";
import {
  apply,
  filmOf,
  merged,
  sceneAt,
  sceneById,
  textOf,
  layerOf,
} from "./variantMergeSupport.ts";

const titleScene = (id: string, text: string) =>
  defineScene({
    id,
    frames: 90,
    background: "#101f3b",
    layers: [{ id: "title", kind: "text", text, size: 40, color: "#ffffff", x: 540, y: 900 }],
  });

test("a variant split outside the range leaves the current scene whole", () => {
  const base = filmOf([titleScene("s1", "one"), titleScene("s2", "two")]);

  const variant = apply(apply(base, { kind: "split", at: 45 }), {
    kind: "text",
    sceneId: "s2",
    layerId: "title",
    range: { from: 90, until: 180 },
    text: "VAR2",
  });

  const result = merged({ base, current: base, variant, range: { from: 90, until: 180 } });

  expect(result.film.scenes.map((scene) => scene.id)).toEqual(["s1", "s2"]);
  expect(sceneAt(result.film, 0)).toEqual(sceneAt(base, 0));
  expect(textOf(sceneAt(result.film, 1), "title")).toBe("VAR2");
  expect(result.taken).toBe(1);
  expect(result.outside).toBe(1);
  expect(result.items).toEqual([]);

  const baseThree = filmOf([
    titleScene("s1", "one"),
    titleScene("s2", "two"),
    titleScene("s3", "three"),
  ]);

  const noChanges = merged({
    base: baseThree,
    current: baseThree,
    variant: apply(baseThree, { kind: "split", at: 45 }),
    range: { from: 200, until: 270 },
  });

  expect(noChanges.film).toEqual(baseThree);
  expect(noChanges.taken).toBe(0);
  expect(noChanges.outside).toBe(1);
  expect(noChanges.items).toEqual([]);
});

test("a full-range variant split matches the variant including generated scene ids", () => {
  const base = filmOf([titleScene("s1", "one")]);
  const variant = apply(base, { kind: "split", at: 45 });
  const result = merged({ base, current: base, variant, range: { from: 0, until: 90 } });

  expect(result.film).toEqual(variant);
  expect(result.film.scenes.map((scene) => scene.id)).toEqual(["s1", "s1-2"]);
  expect(result.taken).toBe(1);
  expect(result.outside).toBe(0);
  expect(result.items).toEqual([]);
});

test("replaying a variant replace on current matches through the shifted range including ids", () => {
  const base = filmOf([
    defineScene({
      id: "s1",
      frames: 90,
      background: "#101f3b",
      layers: [
        { id: "title", kind: "text", text: "one", size: 40, color: "#ffffff", x: 540, y: 900 },
      ],
    }),
    defineScene({
      id: "s2",
      frames: 90,
      background: "#204060",
      layers: [
        { id: "title", kind: "text", text: "two", size: 40, color: "#ffffff", x: 540, y: 900 },
      ],
    }),
    defineScene({
      id: "s3",
      frames: 90,
      background: "#101f3b",
      layers: [
        { id: "title", kind: "text", text: "three", size: 40, color: "#ffffff", x: 540, y: 900 },
      ],
    }),
  ]);

  const variant = apply(base, {
    kind: "replace",
    range: { from: 110, until: 160 },
    src: "replacement.mp4",
    offset: 12,
  });

  let current = apply(base, {
    kind: "text",
    sceneId: "s3",
    layerId: "title",
    range: { from: 180, until: 270 },
    text: "manual",
  });

  current = apply(current, { kind: "speed", rate: 2, range: { from: 0, until: 90 } });

  const range = { from: 65, until: 115 };
  const result = merged({ base, current, variant, range });

  const expected = apply(current, {
    kind: "replace",
    range,
    src: "replacement.mp4",
    offset: 12,
  });

  expect(result.film).toEqual(expected);
  expect(result.film.scenes.map((scene) => scene.id)).toEqual(
    expected.scenes.map((scene) => scene.id),
  );
  expect(result.taken).toBe(3);
  expect(result.outside).toBe(0);
  expect(result.items).toEqual([]);
});

test("coarse unit theirs regroups the chosen variant pieces into their original scene", () => {
  const base = filmOf([titleScene("A", "a"), titleScene("B", "b")]);
  let current = apply(base, { kind: "speed", rate: 0.75, range: { from: 90, until: 180 } });
  current = apply(current, { kind: "trim", range: { from: 152, until: 210 } });

  const variant = apply(apply(base, { kind: "delete", range: { from: 0, until: 90 } }), {
    kind: "speed",
    rate: 1.5,
    range: { from: 0, until: 90 },
  });

  const input = { base, current, variant, range: { from: 0, until: 58 } };
  const mineMerge = merged(input);
  const item = mineMerge.items[0];

  expect(item).toMatchObject({
    id: "shot:B@0.0000000",
    kind: "conflict",
    part: "shot",
    scene: "B",
    mine: { from: 0, until: 58 },
    theirs: { from: 0, until: 60 },
    choice: "mine",
  });
  expect(mineMerge.film).toEqual(current);
  expect(mineMerge.taken).toBe(0);

  const theirsMerge = merged({ ...input, choices: { [item?.id ?? ""]: "theirs" } });

  expect(theirsMerge.film).toEqual(variant);
  expect(theirsMerge.film.scenes).toHaveLength(1);
  expect(theirsMerge.film.scenes[0]?.frames).toBe(60);
  expect(theirsMerge.taken).toBe(1);
});

test("insertion at P equal to either range endpoint counts only the inserted shot because its n/a boundaries follow the variant", () => {
  const base = filmOf([titleScene("s1", "one"), titleScene("s2", "two")]);
  const bonus = defineScene({ id: "bonus", frames: 30, background: "#204060", layers: [] });
  const variant = apply(base, { kind: "insert", at: 90, scene: bonus });
  const atFrom = merged({ base, current: base, variant, range: { from: 90, until: 180 } });
  const atUntil = merged({ base, current: base, variant, range: { from: 0, until: 90 } });

  for (const result of [atFrom, atUntil]) {
    expect(result.film.scenes.map((scene) => scene.id)).toEqual(["s1", "bonus", "s2"]);
    expect(result.film).toEqual(variant);
    expect(result.taken).toBe(1);
    expect(result.outside).toBe(0);
    expect(result.items).toEqual([]);
  }

  const outside = merged({ base, current: base, variant, range: { from: 0, until: 89 } });

  expect(outside.film).toEqual(base);
  expect(outside.taken).toBe(0);
  expect(outside.outside).toBe(1);
  expect(outside.items).toEqual([]);
});

test("deleting a variant shot inside the range removes it; conflict mine keeps current with no join counts from its n/a boundaries", () => {
  const base = filmOf([
    titleScene("s1", "one"),
    titleScene("s2", "two"),
    titleScene("s3", "three"),
  ]);

  const trimmed = apply(base, { kind: "delete", range: { from: 90, until: 180 } });

  const removed = merged({
    base,
    current: base,
    variant: trimmed,
    range: { from: 90, until: 180 },
  });

  expect(removed.film.scenes.map((scene) => scene.id)).toEqual(["s1", "s3"]);
  expect(removed.taken).toBe(1);
  expect(removed.outside).toBe(0);
  expect(removed.items).toEqual([]);

  const current = apply(base, {
    kind: "text",
    sceneId: "s2",
    layerId: "title",
    range: { from: 90, until: 180 },
    text: "CUR2",
  });

  const input = { base, current, variant: trimmed, range: { from: 90, until: 180 } };
  const mineMerge = merged(input);
  const item = mineMerge.items[0];

  expect(item).toMatchObject({
    id: "shot:s2@0.0000000",
    kind: "conflict",
    part: "shot",
    scene: "s2",
    mine: { from: 90, until: 180 },
    theirs: undefined,
    choice: "mine",
  });
  expect(mineMerge.film).toEqual(current);
  expect(mineMerge.taken).toBe(0);

  const theirsMerge = merged({ ...input, choices: { [item?.id ?? ""]: "theirs" } });

  expect(theirsMerge.film.scenes.map((scene) => scene.id)).toEqual(["s1", "s3"]);
  expect(theirsMerge.taken).toBe(1);
});

test("split pieces keep linked captions, fade offsets and motion like the variant", () => {
  const scene = defineScene({
    id: "rich",
    frames: 90,
    background: "#101f3b",
    fadeIn: 60,
    fadeOut: 20,
    layers: [
      {
        id: "title",
        kind: "text",
        text: "linked",
        size: 40,
        color: "#ffffff",
        x: 540,
        y: 900,
        from: 10,
        until: 80,
      },
      {
        id: "rule",
        kind: "box",
        color: "#e34624",
        width: 100,
        height: 8,
        x: 100,
        y: 100,
        toX: 300,
        toY: 120,
        easing: "easeInOut",
        motion: { from: 0, until: 90 },
      },
    ],
  });

  const base = filmOf([scene]);
  const variant = apply(base, { kind: "split", at: 20 });
  const full = merged({ base, current: base, variant, range: { from: 0, until: 90 } });

  expect(full.film).toEqual(variant);
  expect(full.taken).toBe(1);
  expect(full.outside).toBe(0);
  expect(full.items).toEqual([]);
  const right = sceneAt(full.film, 1);

  expect(right.fadeInOffset).toBe(20);
  expect(layerOf(right, "title")).toMatchObject({ linked: true });
  expect(layerOf(right, "rule")).toMatchObject({ motion: { from: -20, until: 70 } });

  const outside = merged({
    base,
    current: base,
    variant,
    range: { from: 21, until: 90 },
  });

  expect(outside.film).toEqual(base);
  expect(outside.taken).toBe(0);
  expect(outside.outside).toBe(1);
  expect(outside.items).toEqual([]);
  expect(sceneById(outside.film, "rich")).toEqual(scene);
});

const clipScene = (id: string, text: string) =>
  defineScene({
    id,
    frames: 60,
    background: "#101f3b",
    clip: { id, from: 0, until: 90 },
    layers: [{ id: "title", kind: "text", text, size: 40, color: "#ffffff", x: 100, y: 100 }],
  });

test("a coarse current unit keeps its pieces around an inserted shot in current order", () => {
  const base = filmOf([clipScene("S", "t")]);
  let current = apply(base, { kind: "speed", range: { from: 0, until: 60 }, rate: 0.75 });
  current = apply(current, { kind: "delete", range: { from: 11, until: 25 } });
  current = apply(current, {
    kind: "insert",
    at: 11,
    scene: defineScene({ id: "X", frames: 20, background: "#faf2e0", layers: [] }),
  });

  const result = merged({
    base,
    current,
    variant: current,
    range: { from: 0, until: 126 },
  });

  expect(result.film).toEqual(current);
  expect(result.film.scenes.map((scene) => scene.id)).toEqual(["S", "X", "S-2"]);
  expect(result.taken).toBe(0);
  expect(result.outside).toBe(0);
  expect(result.items).toEqual([]);
});

test("a variant insertion between coarse variant pieces keeps the variant order", () => {
  const base = filmOf([titleScene("S", "one")]);
  const bonus = defineScene({ id: "bonus", frames: 10, background: "#faf2e0", layers: [] });
  let variant = apply(base, { kind: "speed", range: { from: 0, until: 90 }, rate: 1.5 });
  variant = apply(variant, { kind: "insert", at: 19, scene: bonus });
  const result = merged({ base, current: base, variant, range: { from: 0, until: 90 } });

  expect(result.film).toEqual(variant);
  expect(result.film.scenes.map((scene) => scene.id)).toEqual(["S", "bonus", "S-2"]);
  expect(result.items).toEqual([]);
});

test("coarse unit plus insertion keeps invariants when variant equals current and when base equals current", () => {
  const base = filmOf([clipScene("S", "t")]);
  let current = apply(base, { kind: "speed", range: { from: 0, until: 60 }, rate: 0.75 });
  current = apply(current, { kind: "delete", range: { from: 11, until: 25 } });
  current = apply(current, {
    kind: "insert",
    at: 11,
    scene: defineScene({ id: "X", frames: 20, background: "#faf2e0", layers: [] }),
  });

  const variantIsCurrent = merged({
    base,
    current,
    variant: current,
    range: { from: 10, until: 100 },
  });

  expect(variantIsCurrent.film).toEqual(current);
  expect(variantIsCurrent.items).toEqual([]);
  expect(variantIsCurrent.changes).toEqual([]);

  const simple = filmOf([titleScene("S", "one")]);
  const bonus = defineScene({ id: "bonus", frames: 10, background: "#faf2e0", layers: [] });
  let variant = apply(simple, { kind: "speed", range: { from: 0, until: 90 }, rate: 1.5 });
  variant = apply(variant, { kind: "insert", at: 19, scene: bonus });

  const baseIsCurrent = merged({
    base: simple,
    current: simple,
    variant,
    range: { from: 0, until: 90 },
  });

  expect(baseIsCurrent.film).toEqual(variant);
  expect(baseIsCurrent.items).toEqual([]);
});

test("a variant replacement over a currently split scene keeps the current split scene ids", () => {
  const base = filmOf([
    defineScene({
      id: "scene-04",
      frames: 90,
      background: "#101f3b",
      layers: [
        { id: "title", kind: "text", text: "four", size: 40, color: "#ffffff", x: 100, y: 100 },
      ],
    }),
  ]);

  const current = apply(base, { kind: "split", at: 46 });

  const variant = apply(base, {
    kind: "replace",
    range: { from: 0, until: 90 },
    src: "replacement.mp4",
    offset: 150,
  });

  const range = { from: 0, until: 90 };
  const result = merged({ base, current, variant, range });

  const expected = apply(current, {
    kind: "replace",
    range,
    src: "replacement.mp4",
    offset: 150,
  });

  expect(result.film).toEqual(expected);
  expect(result.film.scenes.map((scene) => scene.id)).toEqual(["scene-04", "scene-04-2"]);
  expect(sceneAt(result.film, 0).video?.offset).toBe(150);
  expect(sceneAt(result.film, 1).video?.offset).toBe(196);
});

test("coarse unit conflict mine keeps the current scene id when the variant has no matching clip span", () => {
  const base = filmOf([titleScene("S", "one")]);
  const current = apply(base, { kind: "speed", range: { from: 0, until: 90 }, rate: 1.1 });
  const variant = apply(base, { kind: "delete", range: { from: 0, until: 30 } });
  const result = merged({ base, current, variant, range: { from: 0, until: 82 } });

  expect(result.film.scenes.map((scene) => scene.id)).toEqual(["S"]);
  expect(sceneAt(result.film, 0).frames).toBe(82);
  expect(result.items).toHaveLength(1);
  expect(result.items[0]).toMatchObject({ kind: "conflict", part: "shot", choice: "mine" });
});

test("coarse unit conflict theirs keeps only the variant piece that starts at its scene 0 id", () => {
  const base = filmOf([titleScene("S", "one")]);
  let current = apply(base, { kind: "delete", range: { from: 0, until: 20 } });
  current = apply(current, { kind: "speed", range: { from: 0, until: 70 }, rate: 1.1 });
  const variant = apply(base, { kind: "split", at: 45 });
  const input = { base, current, variant, range: { from: 0, until: 64 } };
  const mineMerge = merged(input);

  expect(mineMerge.film.scenes.map((scene) => scene.id)).toEqual(["S-2"]);
  expect(mineMerge.items).toHaveLength(1);

  const theirsMerge = merged({
    ...input,
    choices: { [mineMerge.items[0]?.id ?? ""]: "theirs" },
  });

  expect(theirsMerge.film.scenes.map((scene) => ({ id: scene.id, frames: scene.frames }))).toEqual([
    { id: "S-3", frames: 25 },
    { id: "S-2", frames: 45 },
  ]);
});
