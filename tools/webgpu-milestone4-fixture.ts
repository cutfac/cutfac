import { Effect } from "effect";

import { defineVideo, type Composition, type Scene, type Visual } from "../src/core/composition.ts";
import { ffmpeg } from "../src/core/media.ts";
import { Workspace } from "../src/core/workspace.ts";
import { buildMinimalTestGlb } from "../web/src/lib/gpu/gpu-scene3d-math.ts";
import { generateMedia } from "./render-parity-media.ts";

export const partial = { from: 423, until: 553 };

const cube: Visual = {
  kind: "scene3d",
  id: "model",
  x: 90,
  y: 126,
  width: 168,
  height: 168,
  camera: { fov: 40, position: [0, 0.125, 3.1], target: [0, 0.125, 0] },
  environment: "none",
  lights: [
    { kind: "ambient", intensity: 1.2 },
    { kind: "directional", position: [3, 4, 5], intensity: 2.5 },
  ],
  objects: [{ kind: "glb", id: "cube", src: "spin.glb", clipName: "spin_bob", clipLoop: true }],
};

function scene(offset: number, index: number): Scene {
  return {
    id: `shot-${index}`,
    frames: 90,
    background: "#660066",
    video: { src: "clock.mp4", offset },
    ...(index === 8 && { grade: { saturation: 0 }, blur: { radius: 2 } }),
    layers: [
      ...(index === 5 ? [cube] : []),
      {
        kind: "box",
        id: "marker",
        x: 226,
        toX: 338,
        y: 66,
        width: 80,
        height: 44,
        color: "#12ef44",
        ...(index !== 4 && { radius: 10, border: { width: 2, color: "#ffffff" } }),
      },
      { kind: "image", id: "badge", src: "badge.png", x: 282, y: 128, width: 100, height: 60 },
      {
        kind: "text",
        id: "caption",
        text: `Take ${index}`,
        x: 282,
        y: 186,
        size: 28,
        color: "#ffffff",
      },
    ],
  };
}

export const film: Composition = defineVideo({
  version: 1,
  output: "milestone.mp4",
  width: 384,
  height: 216,
  fps: { num: 30000, den: 1001 },
  music: { src: "bed.wav", offset: 7, volume: 0.16 },
  scenes: [11, 47, 83, 29, 67, 104, 21, 53, 72, 98].map(scene),
});

function recolor(base: Composition, index: number, color: string) {
  return defineVideo({
    ...base,
    scenes: base.scenes.map((shot, i) =>
      i === index
        ? { ...shot, layers: shot.layers.map((l) => (l.kind === "box" ? { ...l, color } : l)) }
        : shot,
    ),
  });
}

export const edited: Composition = recolor(film, 3, "#ff1841");

export const audioOnly: Composition = defineVideo({
  ...edited,
  music: { src: "bed.wav", offset: 7, volume: 0.64 },
});

export const variants: readonly Composition[] = ["#875aff", "#fcba03", "#24b5fc"].map((color) =>
  recolor(audioOnly, 7, color),
);

export const replaceModel = Effect.fn("milestone4.replaceModel")(function* (dir: string) {
  yield* (yield* Workspace).writeBytes(`${dir}/spin.glb`, buildMinimalTestGlb("#ff3212"));
});

export const seed = Effect.fn("milestone4.seed")(function* (dir: string) {
  const ws = yield* Workspace;
  yield* ws.writeBytes(`${dir}/spin.glb`, buildMinimalTestGlb("#128aff"));
  yield* generateMedia(yield* ws.abs(`${dir}/badge.png`), "badge.png");
  yield* ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=330:sample_rate=48000:duration=31",
    yield* ws.abs(`${dir}/bed.wav`),
  ]);

  // The flash is below the twelve bits so even the sync frames identify their source.
  const barcode = "geq=lum='if(lt(Y,12)*mod(floor(N/pow(2,floor(X/32))),2),235,16)':cb=128:cr=128";
  const flash = "drawbox=x=0:y=16:w=iw:h=20:color=white:t=fill:enable='eq(mod(n,30),0)'";
  yield* ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "color=black:s=384x216:r=30000/1001:d=7",
    "-f",
    "lavfi",
    "-i",
    "aevalsrc='0.5*sin(2*PI*1000*t)*lt(mod(n,48048),960)':s=48000:d=7",
    "-vf",
    `${barcode},${flash}`,
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "16",
    "-g",
    "30",
    "-bf",
    "0",
    "-video_track_timescale",
    "30000",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    yield* ws.abs(`${dir}/clock.mp4`),
  ]);
});
