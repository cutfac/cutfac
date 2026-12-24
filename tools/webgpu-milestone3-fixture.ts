import { defineVideo } from "../src/core/composition.ts";

export const itemId = "milestone";

export const partial = { from: 11, until: 68 };

export const samples = [2, 3, 6, 11, 17, 18, 19, 20, 33, 38, 39, 42, 51, 52, 53, 57, 67, 71];

const matte = {
  kind: "box",
  id: "matte",
  x: 270,
  y: 540,
  width: 540,
  height: 840,
  color: "#161a24",
} as const;

const cube = {
  kind: "scene3d",
  id: "model",
  from: 3,
  x: 135,
  y: 280,
  width: 240,
  height: 240,
  camera: { fov: 40, position: [0, 0.125, 3.1], target: [0, 0.125, 0] },
  environment: "none",
  lights: [
    { kind: "ambient", intensity: 1.2 },
    { kind: "directional", position: [3, 4, 5], intensity: 2.5 },
  ],
  objects: [{ kind: "glb", id: "blue", src: "spin.glb", clipName: "spin_bob", clipLoop: true }],
} as const;

// sync30 has a frame number at the top and a white flash + 20 ms tone every 30 frames.
// The offsets put those events at 19 and 52, not at the cut or on whole seconds.
export const film = defineVideo({
  version: 1,
  output: "milestone.mp4",
  width: 540,
  height: 960,
  fps: { num: 30, den: 1 },
  scenes: [
    {
      id: "motion",
      frames: 39,
      background: "#660066",
      video: { src: "sync30.mp4", offset: 11 },
      layers: [
        matte,
        cube,
        {
          kind: "scene3d",
          id: "orbit",
          from: 3,
          x: 405,
          y: 280,
          width: 240,
          height: 240,
          camera: {
            fov: 40,
            position: [0, 0, 3.1],
            target: [0, 0, 0],
            orbit: { target: [0, 0, 0], radius: 3.1, azimuthDeg: 0, elevationDeg: 0 },
            toOrbit: { target: [0, 0, 0], radius: 3.1, azimuthDeg: 80, elevationDeg: 0 },
          },
          environment: "studio",
          lights: [{ kind: "directional", position: [3, 4, 5], intensity: 2.5 }],
          objects: [
            {
              kind: "primitive",
              id: "ring",
              // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- composition schema field
              shape: "torus",
              size: [1.7, 1.4, 1],
              material: { color: "#f23012", metalness: 0.4, roughness: 0.3 },
            },
          ],
        },
        {
          kind: "box",
          id: "spring",
          from: 6,
          x: 106,
          y: 520,
          toX: 395,
          width: 160,
          height: 84,
          easing: "spring",
          scaleX: 0.7,
          toScaleX: 1,
          rotation: -20,
          toRotation: 0,
          radius: 24,
          color: "#08ea46",
          gradient: { to: "#09dfdf", angle: 0 },
          border: { width: 6, color: "#ffffff" },
          shadow: { offsetX: 0, offsetY: 14, blur: 5, color: "#db1383" },
        },
        {
          kind: "image",
          id: "badge",
          x: 270,
          y: 692,
          width: 200,
          height: 120,
          radius: 26,
          fit: "contain",
          src: "badge.png",
        },
        { kind: "text", id: "title", x: 270, y: 840, size: 54, color: "#ffffff", text: "Orbit 03" },
      ],
    },
    {
      id: "mono",
      frames: 33,
      background: "#660066",
      video: { src: "sync30.mp4", offset: 47 },
      grade: { saturation: 0 },
      blur: { radius: 4 },
      fadeOut: 8,
      layers: [
        matte,
        { ...cube, x: 270, y: 340, width: 360, height: 360 },
        { kind: "box", id: "swatch", color: "#00ff00", x: 270, y: 690, width: 300, height: 160 },
      ],
    },
  ],
});
