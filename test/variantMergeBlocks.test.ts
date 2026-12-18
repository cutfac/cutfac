import { expect, test } from "bun:test";

import { defineScene, defineVideo } from "../src/core/composition.ts";
import type { MergeInput } from "../src/core/variantMerge.ts";
import { apply, failed, filmOf, merged } from "./variantMergeSupport.ts";

const titleScene = (id: string, text: string, frames = 90) =>
  defineScene({
    id,
    frames,
    background: "#101f3b",
    layers: [{ id: "title", kind: "text", text, size: 40, color: "#ffffff", x: 540, y: 900 }],
  });

test("using the same shot twice inside the range is ambiguous", () => {
  const s1 = titleScene("s1", "one");
  const s2 = titleScene("s2", "two");
  const base = filmOf([s1, s2]);
  const repeated = { id: "s1", from: 0, until: 90 };

  const current = filmOf([
    { ...s1, clip: repeated },
    { ...s2, clip: repeated },
  ]);

  const unavailable = failed({ base, current, variant: base, range: { from: 0, until: 90 } });

  expect(unavailable.reason).toBe("ambiguous");
  expect(unavailable.message).toBe(
    "This version uses the same shot more than once here, so its part can't be matched. Select another range or pick the whole version.",
  );
});

test("ambiguity and its outside count use each piece range instead of the bounding range", () => {
  const base = filmOf([titleScene("S", "hi")]);
  const repeated = { id: "S", from: 0, until: 90 };

  const current = filmOf([
    { ...titleScene("S", "hi"), clip: repeated },
    titleScene("M", "middle"),
    { ...titleScene("S2", "hi"), clip: repeated },
  ]);

  const variant = apply(base, {
    kind: "text",
    sceneId: "S",
    layerId: "title",
    range: { from: 0, until: 90 },
    text: "VAR",
  });

  const input: MergeInput = { base, current, variant, range: { from: 90, until: 180 } };

  const result = merged(input);

  expect(result.film).toEqual(current);
  expect(result.taken).toBe(0);
  expect(result.outside).toBe(1);
  expect(result.items).toEqual([]);

  const quiet = merged({ ...input, variant: base });

  expect(quiet.film).toEqual(current);
  expect(quiet.outside).toBe(0);

  const unavailable = failed({ ...input, range: { from: 0, until: 90 } });
  expect(unavailable.reason).toBe("ambiguous");
});

test("moving shots in the variant is blocked only when a moved shot overlaps the range", () => {
  const a = titleScene("A", "a");
  const b = titleScene("B", "b");
  const c = titleScene("C", "c");
  const base = filmOf([a, b, c]);
  const variant = filmOf([b, a, c]);

  const blocked = failed({ base, current: base, variant, range: { from: 0, until: 90 } });

  expect(blocked.reason).toBe("order");
  expect(blocked.message).toBe(
    "This version moves shots around, so only the whole version can be picked.",
  );

  const allowed = merged({ base, current: base, variant, range: { from: 180, until: 270 } });

  expect(allowed.film).toEqual(base);
  expect(allowed.items).toEqual([]);
  expect(allowed.taken).toBe(0);
});

const box = (id: string) => ({
  id,
  kind: "box" as const,
  width: 10,
  height: 10,
  x: 10,
  y: 10,
  color: "#ffffff",
});

const orderScene = (ids: readonly string[]) =>
  defineScene({ id: "A", frames: 60, background: "#101f3b", layers: ids.map(box) });

test("layer order changes merge as the order part and become an edge item at a partial range", () => {
  const base = filmOf([orderScene(["a", "b", "c"])]);
  const variant = filmOf([orderScene(["c", "b", "a"])]);
  const full = merged({ base, current: base, variant, range: { from: 0, until: 60 } });

  expect(full.film).toEqual(variant);
  expect(full.taken).toBe(1);
  expect(full.outside).toBe(0);
  expect(full.items).toEqual([]);

  const input: MergeInput = { base, current: base, variant, range: { from: 20, until: 40 } };
  const mineMerge = merged(input);
  const item = mineMerge.items[0];

  expect(mineMerge.items).toHaveLength(1);
  expect(item).toMatchObject({
    id: "order:A@0.0000000",
    kind: "edge",
    part: "order",
    scene: "A",
    mine: { from: 0, until: 60 },
    theirs: { from: 0, until: 60 },
    choice: "mine",
  });
  expect(item?.layer).toBeUndefined();
  expect(mineMerge.film).toEqual(base);
  expect(mineMerge.taken).toBe(0);

  const theirsMerge = merged({ ...input, choices: { [item?.id ?? ""]: "theirs" } });

  expect(theirsMerge.film).toEqual(variant);
  expect(theirsMerge.taken).toBe(1);
});

test("format changes and invalid ranges are unavailable requests", () => {
  const base = filmOf([titleScene("A", "a")]);
  const format = defineVideo({ ...base, width: 720 });

  const formatFailure = failed({
    base,
    current: base,
    variant: format,
    range: { from: 0, until: 90 },
  });

  expect(formatFailure.reason).toBe("format");
  expect(formatFailure.message).toBe(
    "This version changes the video's format, so only the whole version can be picked.",
  );

  const empty = failed({ base, current: base, variant: base, range: { from: 10, until: 10 } });
  expect(empty.reason).toBe("invalid");

  const beyond = failed({ base, current: base, variant: base, range: { from: 0, until: 91 } });
  expect(beyond.reason).toBe("invalid");
  expect(beyond.message).toBe("Select a range inside the film.");
});

test("an ambiguous kept piece can be the insertion neighbor and follows its last matching result piece", () => {
  const A = titleScene("A", "a", 30);
  const X = titleScene("X", "x", 30);
  const X2 = titleScene("X2", "x2", 30);
  const B = titleScene("B", "b", 30);
  const clip = { id: "X", from: 0, until: 30 };
  const base = filmOf([A, B]);

  const current = filmOf([A, { ...X, clip }, { ...X2, clip }, B]);

  const variant = filmOf([A, { ...X, clip }, titleScene("Y", "y", 30), B]);

  const result = merged({ base, current, variant, range: { from: 90, until: 120 } });

  expect(result.film.scenes.map((scene) => scene.id)).toEqual(["A", "X", "X2", "Y", "B"]);
  expect(result.taken).toBe(1);
  expect(result.outside).toBe(1);
  expect(result.items).toEqual([]);
});

test("variant n/a joins follow current without counts, and both base and current n/a follow variant", () => {
  const base = filmOf([
    titleScene("s1", "1", 30),
    titleScene("s2", "2", 30),
    titleScene("s3", "3", 30),
  ]);

  const variant = apply(base, { kind: "delete", range: { from: 30, until: 60 } });

  const current = apply(base, {
    kind: "text",
    sceneId: "s2",
    layerId: "title",
    range: { from: 30, until: 60 },
    text: "CUR",
  });

  const full = merged({ base, current, variant, range: { from: 30, until: 60 } });

  expect(full.film).toEqual(current);
  expect(full.items).toHaveLength(1);
  expect(full.items[0]).toMatchObject({
    id: "shot:s2@0.0000000",
    kind: "conflict",
    part: "shot",
    choice: "mine",
  });
  expect(full.taken).toBe(0);
  expect(full.outside).toBe(0);

  const outside = merged({ base, current, variant, range: { from: 0, until: 10 } });

  expect(outside.film).toEqual(current);
  expect(outside.items).toEqual([]);
  expect(outside.taken).toBe(0);
  expect(outside.outside).toBe(1);

  const trimBase = filmOf([titleScene("S", "base", 60)]);
  const trimVariant = apply(trimBase, { kind: "trim", range: { from: 0, until: 30 } });

  const trimCurrent = apply(trimBase, {
    kind: "text",
    sceneId: "S",
    layerId: "title",
    range: { from: 30, until: 60 },
    text: "CUR",
  });

  const trimmed = merged({
    base: trimBase,
    current: trimCurrent,
    variant: trimVariant,
    range: { from: 30, until: 60 },
  });

  expect(trimmed.film).toEqual(trimCurrent);
  expect(trimmed.film.scenes).toHaveLength(1);
  expect(trimmed.film.scenes[0]).toMatchObject({ id: "S", frames: 60 });
  expect(trimmed.items).toHaveLength(1);
  expect(trimmed.items[0]).toMatchObject({
    id: "shot:S@30.0000000",
    kind: "conflict",
    part: "shot",
    choice: "mine",
  });
  expect(trimmed.taken).toBe(0);
  expect(trimmed.outside).toBe(0);
});

test("a variant scene id change replaces the current id inside the range and keeps it outside", () => {
  const layers = [
    {
      id: "title",
      kind: "text" as const,
      text: "same",
      size: 40,
      color: "#ffffff",
      x: 100,
      y: 100,
    },
  ];

  const baseScene = defineScene({
    id: "s1",
    frames: 90,
    background: "#101f3b",
    clip: { id: "s1", from: 0, until: 90 },
    layers,
  });

  const variantScene = defineScene({
    id: "v1",
    frames: 90,
    background: "#101f3b",
    clip: { id: "s1", from: 0, until: 90 },
    layers,
  });

  const base = filmOf([baseScene]);
  const variant = filmOf([variantScene]);
  const inside = merged({ base, current: base, variant, range: { from: 0, until: 90 } });

  expect(inside.film).toEqual(variant);
  expect(inside.film.scenes.map((scene) => scene.id)).toEqual(["v1"]);

  const outside = merged({ base, current: base, variant, range: { from: 10, until: 20 } });

  expect(outside.film).toEqual(base);
  expect(outside.film.scenes.map((scene) => scene.id)).toEqual(["s1"]);
});
