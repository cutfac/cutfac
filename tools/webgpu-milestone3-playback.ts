import { Console, Effect } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { ffmpeg, probeStreams } from "../src/core/media.ts";
import { Workspace } from "../src/core/workspace.ts";
import { buildMinimalTestGlb } from "../web/src/lib/gpu/gpu-scene3d-math.ts";
import { failure } from "./render-parity-error.ts";

const src = "clock60.mp4";

const film = defineVideo({
  version: 1,
  output: "playback.mp4",
  width: 1080,
  height: 1920,
  fps: { num: 60, den: 1 },
  scenes: [
    {
      id: "playback",
      frames: 420,
      background: "#ee0099",
      video: { src },
      grade: { exposure: -0.5 },
      blur: { radius: 4 },
      layers: [
        {
          kind: "scene3d",
          id: "model",
          x: 540,
          y: 600,
          width: 720,
          height: 720,
          camera: { fov: 40, position: [0, 0.125, 3.1], target: [0, 0.125, 0] },
          toneMappingExposure: 1.2,
          environment: "none",
          lights: [
            { kind: "ambient", intensity: 1.2 },
            { kind: "directional", position: [3, 4, 5], intensity: 2.5 },
          ],
          objects: [
            { kind: "glb", id: "blue", src: "bob.glb", clipName: "spin_bob", clipLoop: true },
          ],
        },
        ...Array.from({ length: 7 }, (_, i) => ({
          kind: "box" as const,
          id: `spring${i}`,
          from: 60 * i,
          until: 60 * (i + 1),
          x: i % 2 ? 840 : 180,
          toX: i % 2 ? 180 : 840,
          y: 1140,
          width: 128,
          height: 96,
          easing: "spring" as const,
          color: "#00ff00",
        })),
        { kind: "box", id: "gray", x: 540, y: 1380, width: 200, height: 96, color: "#808080" },
      ],
    },
  ],
});

export const playbackFilm = Effect.fn("milestone3.playbackFilm")(function* (dir: string) {
  const ws = yield* Workspace;
  yield* ws.writeBytes(`${dir}/bob.glb`, buildMinimalTestGlb("#128aff"));
  const path = yield* ws.abs(`${dir}/${src}`);

  // Stamp the zero-based input frame in ten cells, then fixed white and black references.
  const filters = [
    "drawbox=0:0:iw:1480:black:fill",
    ...Array.from(
      { length: 10 },
      (_, bit) => `drawbox=${90 * bit}:0:90:96:white:fill:enable='mod(floor(n/${2 ** bit}),2)'`,
    ),
    "drawbox=900:0:90:96:white:fill",
  ];

  yield* ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=1080x1920:r=60:d=7",
    "-vf",
    filters.join(","),
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-g",
    "60",
    "-video_track_timescale",
    "60000",
    "-movflags",
    "+faststart",
    path,
  ]);
  const { streams } = yield* probeStreams(path);
  const video = streams?.[0];

  if (
    video?.codec_name !== "h264" ||
    video.width !== film.width ||
    video.height !== film.height ||
    video.avg_frame_rate !== "60/1" ||
    video.r_frame_rate !== "60/1" ||
    Number(video.start_time) !== 0 ||
    Number(video.nb_frames) !== 420
  )
    return yield* failure(
      "Expected exactly 420 stamped H.264 pictures at 1080x1920, 60 fps from zero",
    );
  yield* Console.log(
    "ffprobe: stamped 1080x1920 H.264, 420 frames @ 60/1; GLB + spring + grade + blur",
  );

  return film;
});
