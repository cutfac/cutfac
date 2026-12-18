import { expect } from "bun:test";

import { Result } from "effect";

import { applyClipCommand, type ClipCommand } from "../src/core/clipCommands.ts";
import {
  changedRanges,
  defineScene,
  defineVideo,
  type Composition,
} from "../src/core/composition.ts";
import type { Scene, Visual } from "../src/core/compositionScene.ts";
import { mergeVariant, type Merge, type MergeInput } from "../src/core/variantMerge.ts";

const titles = [
  "CUT / 01",
  "첫 장면",
  "리듬을 타고",
  "CUT / 04",
  "자막을 바꿔봐",
  "한 줄의 변화",
  "흐름은 그대로",
  "여기서 다시",
  "마지막 한 컷",
  "CUTFAC",
];

const video = "references/film.mp4";

const audio = "references/score.m4a";

const still = "references/detail.png";

export function summerFilm(): Composition {
  const fps = 30;

  const scenes = titles.map((title, i) => {
    const footage = i === 1 || i === 7;
    const photo = i === 5;
    const light = i % 3 === 1 && !footage;
    const ink = light ? "#152443" : "#f8f5ea";
    const accent = light ? "#e34624" : "#d5f857";
    const objects: Visual[] = [];

    if (photo)
      objects.push({
        kind: "image",
        id: "print",
        src: still,
        x: 540,
        y: 470,
        width: 690,
        height: 460,
      });

    if (footage)
      objects.push({
        kind: "box",
        id: "shade",
        width: 1080,
        height: 260,
        x: 540,
        y: 1330,
        color: "#0a1324",
        opacity: 0.85,
      });

    if (!footage)
      for (let j = 0; j < 5; j++)
        objects.push({
          id: `strip-${j}`,
          kind: "box",
          color: accent,
          width: 92,
          height: 55 + 68 * ((i + j) % 5),
          x: 258 + j * 141,
          y: 1430,
          toY: 1370 + 30 * j,
          easing: "easeInOut",
        });

    const baseline = footage ? 1330 : 950;
    const background = light ? "#faf2e0" : "#101f3b";

    return defineScene({
      id: `scene-${String(i + 1).padStart(2, "0")}`,
      frames: 90,
      background,
      ...(footage && { video: { src: video, offset: (i % 7) * fps, volume: 0 } }),
      fadeOut: i === 9 ? fps : 0,
      layers: [
        ...objects,
        {
          id: "label",
          kind: "text",
          size: 36,
          x: 540,
          y: 172,
          color: accent,
          text: `CUT STUDY     /     ${i + 1} OF 10`,
        },
        {
          id: "rule",
          kind: "box",
          color: accent,
          x: 320,
          toX: 760,
          easing: "easeInOut",
          width: 420,
          height: 8,
          y: baseline - 138,
        },
        {
          id: "title",
          kind: "text",
          text: title,
          color: ink,
          x: 540,
          y: baseline + 20,
          toY: baseline - 20,
          size: 110,
        },
      ],
    });
  });

  return defineVideo({
    version: 1,
    width: 1080,
    height: 1920,
    fps: { num: fps, den: 1 },
    output: "[9x16] Study.mp4",
    music: { src: audio, volume: 0.48 },
    scenes,
  });
}

export function filmOf(scenes: readonly Scene[], music?: Composition["music"]): Composition {
  return defineVideo({
    version: 1,
    width: 1080,
    height: 1920,
    fps: { num: 30, den: 1 },
    output: "out.mp4",
    ...(music !== undefined && { music }),
    scenes,
  });
}

export const apply = (film: Composition, command: ClipCommand): Composition =>
  Result.getOrThrow(applyClipCommand(film, command));

export function merged(input: MergeInput): Merge {
  const result = mergeVariant(input);

  if (Result.isFailure(result))
    throw new Error(`${result.failure.reason}: ${result.failure.message}`);
  const merge = result.success;
  const ids = merge.film.scenes.map((scene) => scene.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(merge.changes).toEqual(changedRanges(input.current, merge.film));

  return merge;
}

export function failed(input: MergeInput) {
  const result = mergeVariant(input);

  if (!Result.isFailure(result)) throw new Error("Expected merge to be unavailable");

  return result.failure;
}

export function sceneById(film: Composition, id: string): Scene {
  const scene = film.scenes.find((item) => item.id === id);

  if (scene === undefined) throw new Error(`Missing scene ${id}`);

  return scene;
}

export function sceneAt(film: Composition, index: number): Scene {
  const scene = film.scenes[index];

  if (scene === undefined) throw new Error(`Missing scene at ${index}`);

  return scene;
}

export function layerOf(scene: Scene, id: string): Visual {
  const layer = scene.layers.find((item) => item.id === id);

  if (layer === undefined) throw new Error(`Missing layer ${id}`);

  return layer;
}

export const textOf = (scene: Scene, id: string): string | undefined => {
  const layer = layerOf(scene, id);

  return layer.kind === "text" ? layer.text : undefined;
};
