import { defineVideo, type Composition, type Scene } from "../src/core/composition.ts";
import type { PlanVersion } from "../src/core/planning.ts";
import type { FilmStill, Shot } from "../src/core/storyboard.ts";
import type { StyleFrame } from "../src/core/styleFrame.ts";

export const scene = (id: string, frames: number, background = "#000000"): Scene => ({
  id,
  frames,
  background,
  layers: [],
});

export const filmOf = (scenes: Scene[], music?: Composition["music"]): Composition =>
  defineVideo({
    version: 1,
    output: "Master.mp4",
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    scenes,
    ...(music !== undefined && { music }),
  });

export const shotOf = (id: string, seconds: number, still?: FilmStill): Shot => ({
  id,
  seconds,
  sketch: "",
  visual: id,
  line: "",
  purpose: id,
  ...(still !== undefined && { still }),
});

export const stillOf = (sceneId: string, digest: string): FilmStill => ({
  src: `history/compositions/assets/${"a".repeat(64)}.png`,
  width: 160,
  height: 90,
  scene: sceneId,
  revision: "revision",
  digest,
  time: 0,
});

export const artSrc = (letter: string) => `history/compositions/assets/${letter.repeat(64)}.png`;

export const frameOf = (background: string, src: string): StyleFrame => ({
  width: 160,
  height: 90,
  background,
  layers: [{ kind: "image", id: "art", x: 80, y: 45, width: 40, height: 40, src }],
});

export const versionOf = (
  id: string,
  shots: Shot[],
  extra: Partial<PlanVersion> = {},
): PlanVersion => ({
  id,
  feedbackId: `feedback-${id}`,
  index: 0,
  at: "2026-01-01T00:00:00.000Z",
  manual: true,
  value: { kind: "board", plan: { title: "From film", why: "Explore", shots } },
  ...extra,
});

export const outline = {
  title: "Outline",
  hook: "Hook",
  cast: "Cast",
  story: "Story",
  look: "Look",
  script: "Script",
};
