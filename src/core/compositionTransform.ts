import { Equal } from "effect";

import type { Scene, Visual } from "./compositionScene.ts";

export const sameEffects = (a: Scene, b: Scene) =>
  Equal.equals(a.grade, b.grade) && Equal.equals(a.blur, b.blur);

export function hasMotion(layer: Visual): boolean {
  return (
    layer.motion !== undefined ||
    layer.toX !== undefined ||
    layer.toY !== undefined ||
    layer.toRotation !== undefined ||
    layer.toScaleX !== undefined ||
    layer.toScaleY !== undefined ||
    (layer.kind === "scene3d" &&
      (layer.camera?.toOrbit !== undefined ||
        layer.camera?.toPosition !== undefined ||
        layer.camera?.toTarget !== undefined ||
        layer.objects.some(
          (object) =>
            object.kind === "glb" ||
            object.toPosition !== undefined ||
            object.toRotation !== undefined ||
            object.toScale !== undefined,
        )))
  );
}

function layerUsesGpuFeatures(layer: Visual): boolean {
  return (
    layer.kind === "scene3d" ||
    layer.easing === "spring" ||
    layer.scaleX !== undefined ||
    layer.scaleY !== undefined ||
    layer.toScaleX !== undefined ||
    layer.toScaleY !== undefined ||
    layer.rotation !== undefined ||
    layer.toRotation !== undefined ||
    layer.anchorX !== undefined ||
    layer.anchorY !== undefined ||
    (layer.kind === "box" &&
      (layer.radius !== undefined ||
        layer.gradient !== undefined ||
        layer.border !== undefined ||
        layer.shadow !== undefined)) ||
    (layer.kind === "image" && (layer.radius !== undefined || layer.fit !== undefined))
  );
}

export function sceneUsesGpuFeatures(scene: Scene): boolean {
  return (
    scene.grade !== undefined || scene.blur !== undefined || scene.layers.some(layerUsesGpuFeatures)
  );
}
