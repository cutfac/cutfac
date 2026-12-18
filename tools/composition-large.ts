import {
  defineScene,
  defineVideo,
  type Caption,
  type Composition,
  type Visual,
} from "../src/core/composition.ts";

const palette = ["#e34624", "#d5f857", "#f8f5ea", "#152443", "#3b82f6", "#f59e0b"];

export function largeFilm(scenes = 200, layersPerScene = 16): Composition {
  const boxCount = Math.max(0, Math.min(layersPerScene - 3, 45));
  const textCount = Math.max(0, Math.min(3, layersPerScene));

  return defineVideo({
    version: 1,
    width: 1080,
    height: 1920,
    fps: { num: 30, den: 1 },
    output: "[9x16] Large.mp4",
    scenes: Array.from({ length: scenes }, (_, sceneIndex) => {
      const layers: Visual[] = [];

      for (let j = 0; j < boxCount; j++) {
        const x = 120 + (j % 5) * 210;
        const y = 260 + j * 105;
        const color = palette[(sceneIndex + j) % palette.length] ?? "#e34624";

        const box: Visual = {
          kind: "box",
          id: `box-${j}`,
          x,
          y,
          width: 150 + (j % 4) * 35,
          height: 90 + (j % 5) * 24,
          color,
        };

        layers.push(
          j % 3 === 0 ? { ...box, toY: Math.max(40, y - 160), easing: "easeInOut" } : box,
        );
      }

      for (let j = 0; j < textCount; j++) {
        const y = 150 + j * 100;
        const color = palette[(sceneIndex + j + 2) % palette.length] ?? "#f8f5ea";

        const caption: Caption = {
          kind: "text",
          id: `text-${j}`,
          x: 540,
          y,
          size: 76 - j * 14,
          color,
          text: j === 0 ? `장면 ${sceneIndex + 1}` : `캡션 ${sceneIndex + 1}-${j + 1}`,
        };

        layers.push(j === 1 ? { ...caption, toY: y - 40 } : caption);
      }

      return defineScene({
        id: `scene-${String(sceneIndex + 1).padStart(3, "0")}`,
        frames: 90,
        background: sceneIndex % 2 === 0 ? "#101f3b" : "#f8f5ea",
        layers,
      });
    }),
  });
}
