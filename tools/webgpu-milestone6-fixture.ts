import { Effect, Schema } from "effect";

import { defineVideo, type Composition, type Visual } from "../src/core/composition.ts";
import { ffmpeg } from "../src/core/media.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { buildMinimalTestGlb } from "../web/src/lib/gpu/gpu-scene3d-math.ts";
import { failure } from "./render-parity-error.ts";

export const itemId = "metal-six";

export const partial = { from: 196, until: 295 } as const;

export const samples = [0, 17, 117, 196, 209, 210, 227, 269, 270, 287, 294, 321] as const;

const shots = [
  { id: "uhd", frames: 210, src: "source.mp4", offset: 0, speed: 1 },
  { id: "fast", frames: 60, src: "retime.mov", offset: 6, speed: 1.25 },
  { id: "slow", frames: 60, src: "slow.webm", offset: 6, speed: 0.75 },
] as const;

const layers: readonly Visual[] = [
  {
    kind: "scene3d",
    id: "model",
    x: 720,
    y: 864,
    width: 1080,
    height: 1080,
    camera: { fov: 40, position: [0, 0.125, 3.1], target: [0, 0.125, 0] },
    environment: "none",
    lights: [
      { kind: "ambient", intensity: 1.2 },
      { kind: "directional", position: [3, 4, 5], intensity: 2.5 },
    ],
    objects: [{ kind: "glb", id: "cube", src: "spin.glb", clipName: "spin_bob", clipLoop: true }],
  },
  {
    kind: "box",
    id: "marker",
    x: 720,
    toX: 3120,
    y: 1728,
    width: 720,
    height: 360,
    radius: 84,
    color: "#08ff22",
    gradient: { to: "#08ff98", angle: 0 },
    border: { width: 48, color: "#ffffff" },
    shadow: { offsetY: 52, blur: 14, color: "#68144c" },
  },
];

export const film: Composition = defineVideo({
  version: 1,
  output: "master.mp4",
  width: 3840,
  height: 2160,
  fps: { num: 30, den: 1 },
  music: { src: "bed.wav", volume: 0.5 },
  scenes: shots.map(({ id, frames, ...video }) => ({
    id,
    frames,
    video,
    background: "#000000",
    grade: { exposure: -0.5 },
    blur: { radius: 12 },
    layers,
  })),
});

// Keep the moving background distinct from the saturated foreground. Stamp before retiming.
const stamp = [
  "eq=saturation=0.32:brightness=-0.1",
  "drawbox=y=0:w=iw:h=ih/12:color=black:t=fill",
  ...Array.from({ length: 11 }, (_, bit) => {
    const enable = bit === 10 ? "" : `:enable='mod(floor(n/${2 ** bit}),2)'`;

    return `drawbox=x=round(iw*${bit}/12):y=0:w=round(iw*${bit + 1}/12)-x:h=ih/12:color=white:t=fill${enable}`;
  }),
].join(",");

const decode = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      frames: Schema.Array(
        Schema.Struct({ pts_time: Schema.FiniteFromString, pict_type: Schema.String }),
      ),
    }),
  ),
);

const seedShot = Effect.fn("milestone6.seedShot")(function* (
  dir: string,
  shot: (typeof shots)[number],
) {
  const ws = yield* Workspace;
  const file = `${dir}/${shot.src}`;
  const mov = shot.id === "fast";
  const uhd = shot.id === "uhd";
  const size = uhd ? "3840x2160" : "1280x720";
  const seconds = uhd ? 7 : mov ? 3 : 2;

  const encoder =
    uhd || mov
      ? ["libx264", "-preset", uhd ? "ultrafast" : "veryfast", "-bf", mov ? "3" : "0", "-crf", "18"]
      : ["libvpx-vp9", "-deadline", "realtime", "-cpu-used", "6", "-b:v", "0", "-crf", "20"];

  yield* ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `testsrc2=size=${size}:rate=30:duration=${seconds}`,
    "-vf",
    mov ? `${stamp},setpts=N+floor(N/7)` : stamp,
    "-fps_mode",
    "passthrough",
    "-c:v",
    ...encoder,
    "-g",
    "30",
    "-pix_fmt",
    "yuv420p",
    yield* ws.abs(file),
  ]);

  const { frames } = yield* runChecked("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "frame=pts_time,pict_type",
    "-of",
    "json",
    yield* ws.regularFile(file),
  ]).pipe(Effect.flatMap(decode));

  const pts = frames.map((frame) => frame.pts_time);

  if (
    pts.length !== seconds * 30 ||
    pts[0] !== 0 ||
    pts.some((t, i) => t <= (pts[i - 1] ?? -1)) ||
    (mov &&
      (!frames.some((frame) => frame.pict_type === "B") ||
        !pts.some((t, i) => t - (pts[i - 1] ?? 0) > 0.05)))
  )
    return yield* failure(`${shot.src}: unexpected source clock, frame count or picture types`);

  return Array.from({ length: shot.frames }, (_, local) => {
    const target = Math.floor(shot.offset + local * shot.speed) / 30 + 0.000001;

    return pts.findLastIndex((t) => t <= target);
  });
});

export const seed = Effect.fn("milestone6.seed")(function* (dir: string) {
  const ws = yield* Workspace;
  yield* ws.safeDirectory(dir);
  yield* ws.writeBytes(`${dir}/spin.glb`, buildMinimalTestGlb("#128aff"));
  yield* ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=330:sample_rate=48000:duration=11",
    yield* ws.abs(`${dir}/bed.wav`),
  ]);
  const ordinals = yield* Effect.forEach(shots, (shot) => seedShot(dir, shot));
  const truth: readonly number[] = ordinals.flat();

  return truth;
});
