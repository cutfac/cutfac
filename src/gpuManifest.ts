import { Schema } from "effect";

import {
  activeLayers,
  type Caption,
  Composition,
  FrameRange,
  layerSources,
  timeline,
} from "./core/composition.ts";

export const GpuManifest = Schema.Struct({ film: Composition, range: FrameRange });

/** Both ends number only the pictures needed for this range, never the audio or a disk path. */
export function gpuMedia({ film, range }: typeof GpuManifest.Type) {
  const sources = new Set<string>();
  const captions: Caption[] = [];

  for (const { scene, from } of timeline(film)) {
    const start = Math.max(0, range.from - from);
    const end = Math.min(scene.frames, range.until - from);

    if (start >= end) continue;

    if (scene.video !== undefined) sources.add(scene.video.src);

    for (const layer of activeLayers(scene, start, end)) {
      if (layer.kind === "text") captions.push(layer);

      for (const src of layerSources(layer)) sources.add(src);
    }
  }

  return { sources: [...sources], captions };
}
