import { Option } from "effect";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import * as THREE from "three/webgpu";

import {
  modelMemoryBytes,
  MAX_LIVE_MODEL_BYTES,
  MAX_MODEL_BYTES,
} from "../../../../src/core/compositionModel.ts";
import type { PreviewResources } from "./gpu-preview-resources";
import { computeAutoFitScale, normalizeScale, resolveClipTime } from "./gpu-scene3d-math";
import type {
  Gpu3DGlbObject,
  Gpu3DLight,
  Gpu3DMaterial,
  Gpu3DObject,
  Gpu3DPrimitiveObject,
  Gpu3DTransform,
  Vec3,
} from "./gpu-scene3d-types";

const origin: Vec3 = [0, 0, 0];

export function applyTransform(target: THREE.Object3D, transform: Gpu3DTransform): void {
  target.position.set(...(transform.position ?? origin));
  target.rotation.set(...(transform.rotation ?? origin), "XYZ");
  target.scale.set(...normalizeScale(transform.scale));
  target.visible = transform.visible ?? true;
}

export function createPrimitiveGeometry(
  kind: Gpu3DPrimitiveObject["shape"],
  size: Vec3 = [1, 1, 1],
): THREE.BufferGeometry {
  const [sx, sy, sz] = size;

  switch (kind) {
    case "box":
      return new THREE.BoxGeometry(sx, sy, sz);
    case "sphere":
      return new THREE.SphereGeometry(0.5, 32, 24).scale(sx, sy, sz);
    case "cylinder":
      return new THREE.CylinderGeometry(0.5, 0.5, 1, 32).scale(sx, sy, sz);
    case "torus":
      return new THREE.TorusGeometry(sx * 0.35, Math.max(0.02, sy * 0.14), 24, 48);
    case "plane":
      return new THREE.PlaneGeometry(sx, sy);
  }
}

export function updateMaterial(material: THREE.MeshStandardMaterial, spec?: Gpu3DMaterial): void {
  const transparent = (spec?.opacity ?? 1) < 1;
  const wireframe = spec?.wireframe ?? false;

  if (material.transparent !== transparent || material.wireframe !== wireframe) {
    material.needsUpdate = true;
  }

  material.color.set(spec?.color ?? "#ffffff");
  material.metalness = spec?.metalness ?? 0.1;
  material.roughness = spec?.roughness ?? 0.5;
  material.emissive.set(spec?.emissive ?? "#000000");
  material.emissiveIntensity = spec?.emissiveIntensity ?? 1;
  material.opacity = spec?.opacity ?? 1;
  material.transparent = transparent;
  material.wireframe = wireframe;
}

export function createMaterial(spec?: Gpu3DMaterial): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial();
  updateMaterial(material, spec);

  return material;
}

export function createLight(spec: Gpu3DLight): THREE.Light {
  switch (spec.kind) {
    case "ambient":
      return new THREE.AmbientLight(spec.color ?? "#ffffff", spec.intensity ?? 0.4);
    case "hemisphere": {
      const light = new THREE.HemisphereLight(
        spec.skyColor ?? "#e2e8f0",
        spec.groundColor ?? "#1e293b",
        spec.intensity ?? 0.6,
      );

      if (spec.position) light.position.set(...spec.position);

      return light;
    }

    case "directional": {
      const light = new THREE.DirectionalLight(spec.color ?? "#ffffff", spec.intensity ?? 2.2);
      const size = spec.shadowMapSize ?? 1024;
      const bounds = spec.shadowBounds ?? 6;
      light.position.set(...spec.position);
      light.target.position.set(...(spec.target ?? origin));
      light.castShadow = spec.castShadow ?? false;
      light.shadow.mapSize.set(size, size);
      light.shadow.bias = spec.shadowBias ?? -0.0005;
      const { camera } = light.shadow;
      camera.left = camera.bottom = -bounds;
      camera.right = camera.top = bounds;
      camera.near = 0.5;
      camera.far = 40;
      camera.updateProjectionMatrix();

      return light;
    }

    case "point": {
      const light = new THREE.PointLight(
        spec.color ?? "#ffffff",
        spec.intensity ?? 1.5,
        spec.distance ?? 0,
        spec.decay ?? 2,
      );

      light.position.set(...spec.position);
      light.castShadow = spec.castShadow ?? false;

      return light;
    }

    case "spot": {
      const light = new THREE.SpotLight(
        spec.color ?? "#ffffff",
        spec.intensity ?? 2,
        spec.distance ?? 0,
        spec.angle ?? Math.PI / 6,
        spec.penumbra ?? 0.2,
        spec.decay ?? 2,
      );

      light.position.set(...spec.position);
      light.target.position.set(...(spec.target ?? origin));
      light.castShadow = spec.castShadow ?? false;

      return light;
    }
  }
}

export function addLight(group: THREE.Group, spec: Gpu3DLight, shadowScale = 1): void {
  const light = createLight(spec);

  if (
    shadowScale < 1 &&
    light.castShadow &&
    (light instanceof THREE.DirectionalLight ||
      light instanceof THREE.PointLight ||
      light instanceof THREE.SpotLight)
  ) {
    const size = Math.max(1, Math.floor(light.shadow.mapSize.x * shadowScale));
    light.shadow.mapSize.set(size, size);
  }

  group.add(light);

  if (light instanceof THREE.DirectionalLight || light instanceof THREE.SpotLight) {
    group.add(light.target);
  }
}

export function disposeObject3D(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const skeletons = new Set<THREE.Skeleton>();

  root.traverse((node) => {
    node.dispose();

    if (node instanceof THREE.SkinnedMesh) skeletons.add(node.skeleton);

    if (!(node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points))
      return;

    geometries.add(node.geometry);

    if (Array.isArray(node.material)) {
      for (const material of node.material) materials.add(material);
    } else materials.add(node.material);
  });

  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof THREE.Texture) textures.add(value);
    }

    material.dispose();
  }

  for (const texture of textures) {
    texture.dispose();

    if ("ImageBitmap" in globalThis && texture.image instanceof ImageBitmap) texture.image.close();
  }

  for (const geometry of geometries) geometry.dispose();

  for (const skeleton of skeletons) skeleton.dispose();
}

function bufferFor(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;

  if (
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength &&
    data.buffer instanceof ArrayBuffer
  ) {
    return data.buffer;
  }

  return new Uint8Array(data).buffer;
}

async function fetchModel(
  src: string,
  budget: ModelBudget,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await fetch(src, { redirect: "error", ...(signal && { signal }) });

  if (!response.ok || !response.body) throw new Error(`Model unavailable (${response.status})`);
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) break;
    length += value.byteLength;

    if (length > budget.available) {
      await reader.cancel();
      throw new Error("3D model exceeds the 128 MiB file or 512 MiB shared live model budget");
    }

    chunks.push(value);
  }

  const bytes = new Uint8Array(length);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes.buffer;
}

function modelLoader() {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    // GLTFLoader makes temporary blob URLs for images in buffer views. The
    // byte guard rejects all model-supplied blob URLs before parsing.
    if (url.startsWith("data:") || url.startsWith("blob:")) return url;
    throw new Error("External 3D resources are not allowed");
  });

  return new GLTFLoader(manager);
}

class GlbAsset {
  readonly wrapper = new THREE.Group();
  private readonly inner = new THREE.Group();
  private readonly boundsMin: Vec3;
  private readonly boundsMax: Vec3;
  private readonly mixer: THREE.AnimationMixer;
  private action: THREE.AnimationAction | undefined;
  private castShadow: boolean | undefined;
  private receiveShadow: boolean | undefined;

  constructor(
    private readonly gltf: GLTF,
    readonly source: string | ArrayBufferLike,
    readonly offset: number,
    readonly length: number,
    private readonly release: () => void,
  ) {
    const bounds = new THREE.Box3().setFromObject(gltf.scene);
    this.boundsMin = bounds.min.toArray();
    this.boundsMax = bounds.max.toArray();
    this.mixer = new THREE.AnimationMixer(gltf.scene);
    this.inner.add(gltf.scene);
    this.wrapper.add(this.inner);
  }

  sync(spec: Gpu3DGlbObject): void {
    const cast = spec.castShadow ?? false;
    const receive = spec.receiveShadow ?? false;

    if (cast !== this.castShadow || receive !== this.receiveShadow) {
      this.gltf.scene.traverse((node) => {
        if (node instanceof THREE.Mesh) {
          node.castShadow = cast;
          node.receiveShadow = receive;
        }
      });
      this.castShadow = cast;
      this.receiveShadow = receive;
    }

    if (spec.normalizeHeight === undefined) {
      this.inner.position.set(0, 0, 0);
      this.inner.scale.setScalar(1);
    } else {
      const fit = computeAutoFitScale(this.boundsMin, this.boundsMax, spec.normalizeHeight);
      this.inner.position.set(...fit.offset);
      this.inner.scale.setScalar(fit.scale);
    }

    applyTransform(this.wrapper, spec);
    this.animate(spec);
    this.wrapper.updateMatrixWorld(true);
  }

  private resetAnimation(): void {
    if (!this.action) return;

    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.gltf.scene);
    this.action = undefined;
  }

  private animate(spec: Gpu3DGlbObject): void {
    const clips = this.gltf.animations;

    const clip =
      spec.clipName === undefined ? clips[0] : clips.find((c) => c.name === spec.clipName);

    if (!clip && spec.clipName !== undefined)
      throw new Error(`Unknown animation clip "${spec.clipName}" in model "${spec.id}"`);

    if (spec.clipTime === undefined || this.action?.getClip() !== clip) this.resetAnimation();

    if (!clip || spec.clipTime === undefined) return;

    if (!this.action) {
      this.action = this.mixer.clipAction(clip);
      // resolveClipTime handles wrapping; don't wrap a clamped final frame back to zero.
      this.action.setLoop(THREE.LoopOnce, 1);
      this.action.clampWhenFinished = true;
    }

    this.action.enabled = true;
    this.action.paused = false;
    this.action.setEffectiveTimeScale(1).setEffectiveWeight(1).play();
    this.mixer.setTime(resolveClipTime(spec.clipTime, clip.duration, spec.clipLoop ?? true));
  }

  dispose(): void {
    try {
      this.resetAnimation();
      this.wrapper.removeFromParent();
      disposeObject3D(this.wrapper);
    } finally {
      this.release();
    }
  }
}

export class ModelBudget {
  private live = 0;

  constructor(readonly preview?: PreviewResources) {}

  get available() {
    return Math.min(MAX_MODEL_BYTES, MAX_LIVE_MODEL_BYTES - this.live);
  }

  reserve(bytes: Uint8Array, id: string): () => void {
    const cost = modelMemoryBytes(bytes);

    if (Option.isNone(cost))
      throw new Error(
        `Model "${id}" must be a self-contained GLB or glTF 2.0 file within memory limits, with static PNG, JPEG or WebP textures up to 8192 per side and 32 megapixels total`,
      );

    if (this.live + cost.value > MAX_LIVE_MODEL_BYTES)
      throw new Error(`Model "${id}" exceeds the shared 512 MiB live 3D model budget`);
    const release = this.preview?.reserve("model", cost.value);
    this.live += cost.value;

    return () => {
      this.live -= cost.value;
      release?.();
    };
  }
}

export class GlbAssetCache {
  private readonly loader = modelLoader();
  private readonly assets = new Map<string, GlbAsset>();

  constructor(private readonly budget = new ModelBudget()) {}

  retain(objects: readonly Gpu3DObject[]): void {
    for (const [id, asset] of this.assets) {
      const current = objects.find((object) => object.kind === "glb" && object.id === id);

      if (current?.kind === "glb" && (current.src === undefined || current.src === asset.source))
        continue;
      this.assets.delete(id);
      asset.dispose();
    }
  }

  async sync(spec: Gpu3DGlbObject, signal?: AbortSignal): Promise<THREE.Group> {
    const source =
      spec.src !== undefined
        ? spec.src
        : spec.data instanceof Uint8Array
          ? spec.data.buffer
          : spec.data;

    const offset = spec.data instanceof Uint8Array ? spec.data.byteOffset : 0;
    const length = spec.data?.byteLength ?? 0;
    let asset = this.assets.get(spec.id);

    if (!asset || asset.source !== source || asset.offset !== offset || asset.length !== length) {
      this.assets.delete(spec.id);
      asset?.dispose();

      if (length > this.budget.available)
        throw new Error("3D model exceeds the 128 MiB file or 512 MiB shared live model budget");

      signal?.throwIfAborted();
      const finish = this.budget.preview?.reserve("parse", 1);

      try {
        const data =
          spec.src !== undefined
            ? await fetchModel(spec.src, this.budget, signal)
            : bufferFor(spec.data);

        signal?.throwIfAborted();
        const release = this.budget.reserve(new Uint8Array(data), spec.id);

        try {
          const gltf = await this.loader.parseAsync(data, "");
          asset = new GlbAsset(gltf, source, offset, length, release);
        } catch (error) {
          release();
          throw error;
        }

        this.assets.set(spec.id, asset);
      } finally {
        finish?.();
      }
    }

    try {
      signal?.throwIfAborted();
      asset.sync(spec);

      return asset.wrapper;
    } catch (error) {
      this.assets.delete(spec.id);
      asset.dispose();
      throw error;
    }
  }

  dispose(): void {
    for (const asset of this.assets.values()) asset.dispose();

    this.assets.clear();
  }
}
