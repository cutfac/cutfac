import {
  activeLayers,
  placement,
  progressAt,
  secondsAt,
  type FrameRate,
  type Scene,
  type Visual,
} from "../../../src/core/composition.ts";
import { scene3dCapacity } from "../../../src/core/compositionScene3d.ts";
import { PreviewResources } from "./gpu/gpu-preview-resources.ts";
import { normalizeScale } from "./gpu/gpu-scene3d-math.ts";
import type { Gpu3DObject, Gpu3DSceneSpec, Vec3 } from "./gpu/gpu-scene3d-types.ts";
import type { GpuScene3DRenderer, ModelBudget } from "./gpu/gpu-scene3d.ts";
import type { PreviewRole } from "./preview-priority.ts";

type SceneLayer = Extract<Visual, { kind: "scene3d" }>;

const zero: Vec3 = [0, 0, 0];

export function evaluateScene3DLayer(
  layer: SceneLayer,
  span: ReturnType<typeof placement>,
  frame: number,
  fps: FrameRate,
  sourceUrl: (src: string) => string,
): Gpu3DSceneSpec {
  const t = progressAt(layer, span, frame);
  const elapsed = secondsAt(fps, frame - span.origin);
  const mix = (a: number, b = a) => (t === 1 ? b : a + (b - a) * t);

  const mixSize = (a: number, b = a) => {
    const value = mix(a, b);

    if (a > 0 && b > 0) return Math.max(Math.min(1e-6, a, b), value);

    if (a < 0 && b < 0) return Math.min(Math.max(-1e-6, a, b), value);

    return value;
  };

  const vector = (a: Vec3, b: Vec3 = a, interpolate = mix): Vec3 => [
    interpolate(a[0], b[0]),
    interpolate(a[1], b[1]),
    interpolate(a[2], b[2]),
  ];

  const { orbit, toOrbit, toPosition: cameraEnd, toTarget, ...camera } = layer.camera;

  return {
    width: layer.width,
    height: layer.height,
    ...(layer.background !== undefined && { background: layer.background }),
    ...(layer.environment !== undefined && { environment: layer.environment }),
    ...(layer.toneMappingExposure !== undefined && {
      toneMappingExposure: layer.toneMappingExposure,
    }),
    ...(layer.lights && { lights: layer.lights }),
    camera: {
      ...camera,
      position: vector(camera.position, cameraEnd),
      target: vector(camera.target, toTarget),
      ...(orbit && {
        orbit: {
          target: vector(orbit.target, toOrbit?.target ?? toTarget),
          radius: mixSize(orbit.radius, toOrbit?.radius),
          azimuthDeg: mix(orbit.azimuthDeg, toOrbit?.azimuthDeg),
          elevationDeg: mix(orbit.elevationDeg, toOrbit?.elevationDeg),
        },
      }),
    },
    objects: layer.objects.map(({ toPosition, toRotation, toScale, ...object }): Gpu3DObject => {
      const transform = {
        position: vector(object.position ?? zero, toPosition),
        rotation: vector(object.rotation ?? zero, toRotation),
        scale: vector(
          normalizeScale(object.scale),
          normalizeScale(toScale ?? object.scale),
          mixSize,
        ),
      };

      if (object.kind === "primitive") return { ...object, ...transform };
      const { clipSpeed = 1, clipOffset = 0, ...model } = object;

      return {
        ...model,
        ...transform,
        src: sourceUrl(model.src),
        clipTime: clipOffset + elapsed * clipSpeed,
      };
    }),
  };
}

function sizePanels(panels: Map<string, Gpu3DSceneSpec>, scale: number) {
  // Admission estimates, not driver allocation sizes: FP16 color + 4x MSAA,
  // depth, canvas, output copy, studio PMREM scratch and shadow faces.
  const mib = 1024 * 1024;

  const estimates = Array.from(panels, ([id, spec]) => {
    let shadows = 0;

    for (const light of spec.lights ?? []) {
      if (!("castShadow" in light) || !light.castShadow) continue;
      const side = light.kind === "directional" ? (light.shadowMapSize ?? 1024) : 512;
      shadows += side ** 2 * (light.kind === "point" ? 6 : 1) * 16;
    }

    const fixed = spec.environment === "none" ? 0 : 12 * mib;
    const pixels = spec.width * spec.height * 96;

    return { id, spec, fixed, pixels, shadows };
  });

  const overhead = estimates.reduce((sum, panel) => sum + panel.fixed, 0);
  const variable = estimates.reduce((sum, panel) => sum + panel.pixels + panel.shadows, 0);
  const factor = Math.min(1, scale, Math.sqrt((248 * mib - overhead) / variable));

  for (const { id, spec, fixed, shadows } of estimates) {
    const width = Math.max(1, Math.round(spec.width * factor));
    const height = Math.max(1, Math.round(spec.height * factor));
    const bytes = fixed + width * height * 96 + Math.ceil(shadows * factor ** 2);
    panels.set(id, { ...spec, preview: { width, height, shadowScale: factor, bytes } });
  }
}

export class CompositionScenes {
  readonly #renderers = new Map<string, GpuScene3DRenderer>();
  readonly #lifetime = new AbortController();
  #budget: ModelBudget | undefined;
  #device: GPUDevice | undefined;
  #pending: Promise<ReadonlyMap<string, GPUTexture>> | undefined;
  #disposed: Promise<void> | undefined;
  #preview: PreviewResources | undefined;

  constructor(private readonly role?: PreviewRole) {}

  async render(
    device: GPUDevice,
    scene: Scene,
    frame: number,
    fps: FrameRate,
    sourceUrl: (src: string) => string,
    signal?: AbortSignal,
    scale?: number,
  ): Promise<ReadonlyMap<string, GPUTexture>> {
    this.#lifetime.signal.throwIfAborted();

    if (this.#pending) throw new Error("3D composition is busy");

    const active = signal
      ? AbortSignal.any([signal, this.#lifetime.signal])
      : this.#lifetime.signal;

    this.#pending = this.#prepare(device, scene, frame, fps, sourceUrl, active, scale);

    try {
      return await this.#pending;
    } finally {
      this.#pending = undefined;
    }
  }

  async #prepare(
    device: GPUDevice,
    scene: Scene,
    frame: number,
    fps: FrameRate,
    sourceUrl: (src: string) => string,
    signal: AbortSignal,
    scale = 1,
  ) {
    if (!this.role) return this.#render(device, scene, frame, fps, sourceUrl, signal);

    if (this.#preview?.device !== device) {
      if (this.#preview) await this.#preview.release();
      this.#preview = new PreviewResources(device, this.role, () => this.#clear());
    }

    const preview = this.#preview;
    preview.begin();
    let complete = false;

    try {
      const textures = await this.#render(device, scene, frame, fps, sourceUrl, signal, scale);

      for (const texture of textures.values()) preview.output(texture);
      complete = true;

      return textures;
    } finally {
      preview.end(!complete);
    }
  }

  async #render(
    device: GPUDevice,
    scene: Scene,
    frame: number,
    fps: FrameRate,
    sourceUrl: (src: string) => string,
    signal: AbortSignal,
    scale?: number,
  ) {
    signal.throwIfAborted();

    const panels = activeLayers(scene, frame, frame + 1).filter(
      (layer) => layer.kind === "scene3d",
    );

    const capacity = scene3dCapacity(panels);

    if (capacity !== true) throw new Error(capacity);
    const active = new Map<string, Gpu3DSceneSpec>();

    for (const layer of panels) {
      const span = placement(layer, scene.frames);
      active.set(layer.id, evaluateScene3DLayer(layer, span, frame, fps, sourceUrl));
    }

    if (scale !== undefined && active.size) sizePanels(active, scale);

    for (const [id, renderer] of this.#renderers) {
      const spec = active.get(id);

      if (device === this.#device && spec) {
        renderer.retainModels(spec);
        continue;
      }

      this.#renderers.delete(id);
      await renderer.dispose();
    }

    this.#device = device;
    const textures = new Map<string, GPUTexture>();
    signal.throwIfAborted();

    if (active.size === 0) return textures;
    const { GpuScene3DRenderer, ModelBudget } = await import("./gpu/gpu-scene3d.ts");
    this.#budget ??= new ModelBudget(this.#preview);

    for (const [id, spec] of active) {
      signal.throwIfAborted();
      const renderer = this.#renderers.get(id) ?? new GpuScene3DRenderer(this.#budget);
      this.#renderers.set(id, renderer);

      try {
        textures.set(id, await renderer.renderToTexture(spec, device, signal));
      } catch (error) {
        this.#renderers.delete(id);
        await renderer.dispose();
        throw error;
      }

      signal.throwIfAborted();
    }

    return textures;
  }

  dispose(): Promise<void> {
    this.#lifetime.abort();

    return (this.#disposed ??= this.#teardown());
  }

  async #teardown() {
    try {
      await this.#pending;
    } catch {
      // The render caller receives the failure.
    }

    if (this.#preview) await this.#preview.release();
    else await this.#clear();
  }

  async #clear() {
    const closing = Array.from(this.#renderers.values(), (renderer) => renderer.dispose());
    this.#renderers.clear();
    this.#budget = undefined;
    this.#device = undefined;
    const results = await Promise.allSettled(closing);
    const failure = results.find((result) => result.status === "rejected");

    if (failure) throw failure.reason;
  }
}
