import { defineVideo, type Composition, type Scene } from "../src/core/composition.ts";
import type { Concept, Shot } from "../src/core/storyboard.ts";

export const shot = (id: string): Shot => ({
  id,
  seconds: 1,
  sketch: "🌱",
  visual: `Shot ${id}`,
  line: "",
  purpose: "Beat",
});

export const plan = (...ids: string[]): Concept => ({
  title: "Plan",
  why: "Test",
  shots: ids.map((id) => shot(id)),
});

export const scene = (id: string, frames = 30, clip?: Scene["clip"]): Scene => {
  const base: Scene = { id, frames, background: "#000000", layers: [] };

  return clip === undefined ? base : { ...base, clip };
};

export const video = (scenes: readonly Scene[]): Composition =>
  defineVideo({
    version: 1,
    output: "Output.mp4",
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    scenes: [...scenes],
  });
