import {
  defineScene,
  defineVideo,
  type Composition,
  type FrameRate,
  type Scene,
  type Track,
  type Visual,
} from "../src/core/composition.ts";
import type { MediaName } from "./render-parity-media.ts";
import type { BoxColor } from "./render-parity-metrics.ts";

export const SOURCE_FPS = new Map<string, FrameRate>([
  ["bar24.mp4", { num: 24, den: 1 }],
  ["bar2997.mp4", { num: 30000, den: 1001 }],
  ["bar30.mp4", { num: 30, den: 1 }],
  ["bar601.mp4", { num: 30, den: 1 }],
  ["barhlg.mp4", { num: 30, den: 1 }],
  ["barpq.mp4", { num: 30, den: 1 }],
  ["silent1080.mp4", { num: 30, den: 1 }],
  ["sync30.mp4", { num: 30, den: 1 }],
]);

export const sourceFpsFor = (src: string, fallback: FrameRate) => SOURCE_FPS.get(src) ?? fallback;

const RATE: FrameRate = { num: 30, den: 1 };

export interface OverlaySpec {
  readonly unit: "frame" | "px";
  readonly color: BoxColor;
  readonly row: number;
  readonly scale: number;
  readonly layerId: (frame: number) => string;
}

export interface ParityCase {
  readonly name: string;
  readonly title: string;
  readonly media: ReadonlyArray<MediaName>;
  readonly film: Composition;
  readonly frames: ReadonlyArray<number>;
  readonly hdr?: boolean;
  readonly overlay?: OverlaySpec;
  readonly overlayModulus?: number;
  readonly playback?: { readonly seconds: number };
}

function film(name: string, scenes: ReadonlyArray<Scene>, music?: Track) {
  const base = {
    version: 1 as const,
    width: 720,
    height: 1280,
    fps: RATE,
    output: `parity-${name}.mp4`,
    scenes: [...scenes],
  };

  return defineVideo(music === undefined ? base : { ...base, music });
}

function singleVideoScene(
  id: string,
  frames: number,
  src: string,
  extra: {
    readonly offset?: number;
    readonly volume?: number;
    readonly background?: string;
    readonly fadeIn?: number;
    readonly fadeOut?: number;
    readonly layers?: ReadonlyArray<Visual>;
  } = {},
) {
  const video =
    extra.offset === undefined
      ? extra.volume === undefined
        ? { src }
        : { src, volume: extra.volume }
      : extra.volume === undefined
        ? { src, offset: extra.offset }
        : { src, offset: extra.offset, volume: extra.volume };

  const base = {
    id,
    frames,
    background: extra.background ?? "#000000",
    video,
    layers: [...(extra.layers ?? [])],
  };

  const faded = extra.fadeIn === undefined ? base : { ...base, fadeIn: extra.fadeIn };

  return defineScene(extra.fadeOut === undefined ? faded : { ...faded, fadeOut: extra.fadeOut });
}

const fps24 = film("fps24", [singleVideoScene("clip", 90, "bar24.mp4")]);

const fps24Frames = [0, 1, 2, 3, 4, 5, 6, 28, 29, 30, 31, 32, 58, 59, 60, 61, 62, 89];

const fps2997 = film("fps2997", [singleVideoScene("clip", 90, "bar2997.mp4", { offset: 7 })]);

const speedScenes = [
  defineScene({
    id: "fast",
    frames: 60,
    background: "#000000",
    video: { src: "bar30.mp4", speed: 1.5 },
    layers: [],
  }),
  defineScene({
    id: "slow",
    frames: 60,
    background: "#000000",
    video: { src: "bar30.mp4", speed: 0.5, phase: 0.5 },
    layers: [],
  }),
  defineScene({
    id: "double",
    frames: 45,
    background: "#000000",
    video: { src: "bar30.mp4", speed: 2 },
    layers: [],
  }),
];

const speed = film("speed", speedScenes);

function sceneFrames(start: number, frames: number) {
  const middle = Math.floor((frames - 1) / 2);

  return [0, 1, 2, middle, frames - 3, frames - 2, frames - 1].map((local) => start + local);
}

const speedFrames = [...sceneFrames(0, 60), ...sceneFrames(60, 60), ...sceneFrames(120, 45)];

const speed24 = film("speed24", [
  defineScene({
    id: "fast24",
    frames: 60,
    background: "#000000",
    video: { src: "bar24.mp4", speed: 1.5 },
    layers: [],
  }),
  defineScene({
    id: "slow24",
    frames: 60,
    background: "#000000",
    video: { src: "bar24.mp4", speed: 0.5, phase: 0.5 },
    layers: [],
  }),
]);

const speed24Frames = [...sceneFrames(0, 60), ...sceneFrames(60, 60)];

const fade = film("fade", [singleVideoScene("fade", 90, "bar30.mp4", { fadeIn: 15, fadeOut: 15 })]);

const fadeFrames = [0, 3, 7, 14, 15, 45, 74, 75, 80, 86, 89];

const motionBoxes = [
  ["linear", "#ff2020", 200, "linear"],
  ["easeIn", "#20c040", 320, "easeIn"],
  ["easeOut", "#2060ff", 440, "easeOut"],
  ["easeInOut", "#f0d020", 560, "easeInOut"],
] as const;

const motionLayers: ReadonlyArray<Visual> = [
  ...motionBoxes.map(([id, color, y, easing]): Visual => ({
    id,
    kind: "box",
    color,
    width: 40,
    height: 40,
    x: 60,
    y,
    toX: 700,
    easing,
  })),
  {
    id: "text",
    kind: "text",
    text: "parity",
    size: 48,
    color: "#ffffff",
    x: 360,
    y: 760,
    toY: 1160,
  },
  {
    id: "badge",
    kind: "image",
    src: "badge.png",
    width: 200,
    height: 120,
    x: 180,
    y: 900,
    toX: 540,
    toY: 1080,
    opacity: 0.7,
  },
];

const motion = film("motion", [
  defineScene({
    id: "motion",
    frames: 90,
    background: "#101820",
    layers: [...motionLayers],
  }),
]);

const motionFrames = Array.from({ length: 15 }, (_, index) => index * 6).concat(89);

const overlap = film("overlap", [
  singleVideoScene("overlap", 60, "bar30.mp4", {
    background: "#202020",
    layers: [
      {
        id: "badge",
        kind: "image",
        src: "badge.png",
        width: 200,
        height: 120,
        x: 360,
        y: 640,
      },
      {
        id: "panel",
        kind: "box",
        color: "#ffaa00",
        width: 240,
        height: 240,
        x: 360,
        y: 640,
        opacity: 0.5,
      },
      {
        id: "title",
        kind: "text",
        text: "Overlap",
        size: 64,
        color: "#ffffff",
        x: 360,
        y: 640,
      },
    ],
  }),
]);

const overlapFrames = [0, 15, 30, 59];

const bt601 = film("bt601", [singleVideoScene("bt601", 60, "bar601.mp4")]);

const hlg = film("hlg", [singleVideoScene("hlg", 60, "barhlg.mp4")]);

const pq = film("pq", [singleVideoScene("pq", 60, "barpq.mp4")]);

const audio = film(
  "audio",
  [
    singleVideoScene("voice", 60, "bar30.mp4", { volume: 0.5 }),
    defineScene({
      id: "fast",
      frames: 60,
      background: "#000000",
      video: { src: "bar30.mp4", speed: 1.5 },
      layers: [],
    }),
  ],
  { src: "tone.m4a", volume: 0.8 },
);

const flashFrames = [0, 30, 60, 90, 120, 150, 180, 210];

const syncLayers: ReadonlyArray<Visual> = [
  ...flashFrames.map((frame): Visual => ({
    id: `red${frame}`,
    kind: "box",
    color: "#ff0000",
    width: 24,
    height: 24,
    x: 360,
    y: 640,
    from: frame,
    until: frame + 1,
  })),
  ...[0, 90, 180].map((start, index): Visual => {
    const until = Math.min(start + 90, 240);

    return {
      id: `blue${index + 1}`,
      kind: "box",
      color: "#0000ff",
      width: 16,
      height: 16,
      x: 8,
      y: 208,
      toX: 8 + 8 * (until - start - 1),
      easing: "linear",
      from: start,
      until,
    };
  }),
];

const sync = film("sync", [singleVideoScene("sync", 240, "sync30.mp4", { layers: syncLayers })]);

const syncFrames = [1, 15, 45, 75, 105, 135, 165, 195, 225, 239];

const silent1080 = defineVideo({
  ...film("silent1080", [
    singleVideoScene("first", 60, "silent1080.mp4"),
    singleVideoScene("second", 60, "silent1080.mp4"),
    singleVideoScene("third", 60, "silent1080.mp4"),
  ]),
  width: 1080,
  height: 1920,
});

export const CASES: ReadonlyArray<ParityCase> = [
  {
    name: "fps24",
    title: "Parity fps24",
    media: ["bar24.mp4"],
    film: fps24,
    frames: fps24Frames,
    playback: { seconds: 3 },
  },
  {
    name: "fps2997",
    title: "Parity fps2997",
    media: ["bar2997.mp4"],
    film: fps2997,
    frames: fps24Frames,
  },
  {
    name: "speed",
    title: "Parity speed",
    media: ["bar30.mp4"],
    film: speed,
    frames: speedFrames,
    playback: { seconds: 5.5 },
  },
  {
    name: "speed24",
    title: "Parity speed24",
    media: ["bar24.mp4"],
    film: speed24,
    frames: speed24Frames,
    playback: { seconds: 4 },
  },
  {
    name: "fade",
    title: "Parity fade",
    media: ["bar30.mp4"],
    film: fade,
    frames: fadeFrames,
  },
  {
    name: "motion",
    title: "Parity motion",
    media: ["badge.png"],
    film: motion,
    frames: motionFrames,
    overlay: { unit: "px", color: "red", row: 200, scale: 1, layerId: () => "linear" },
  },
  {
    name: "overlap",
    title: "Parity overlap",
    media: ["bar30.mp4", "badge.png"],
    film: overlap,
    frames: overlapFrames,
  },
  {
    name: "bt601",
    title: "Parity bt601",
    media: ["bar601.mp4"],
    film: bt601,
    frames: [0, 30],
  },
  {
    name: "hlg",
    title: "Parity hlg",
    media: ["barhlg.mp4"],
    film: hlg,
    frames: [0, 30],
    hdr: true,
  },
  {
    name: "pq",
    title: "Parity pq",
    media: ["barpq.mp4"],
    film: pq,
    frames: [0, 30],
    hdr: true,
  },
  {
    name: "audio",
    title: "Parity audio",
    media: ["bar30.mp4", "tone.m4a"],
    film: audio,
    frames: [],
    playback: { seconds: 4 },
  },
  {
    name: "silent1080",
    title: "Parity silent 1080p cuts",
    media: ["silent1080.mp4"],
    film: silent1080,
    frames: [],
    playback: { seconds: 6 },
  },
  {
    name: "sync",
    title: "Parity sync",
    media: ["sync30.mp4"],
    film: sync,
    frames: syncFrames,
    overlay: {
      unit: "frame",
      color: "blue",
      row: 208,
      scale: 8,
      layerId: (frame) => `blue${Math.floor(frame / 90) + 1}`,
    },
    overlayModulus: 90,
    playback: { seconds: 8 },
  },
];
