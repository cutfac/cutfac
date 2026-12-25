import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import * as THREE from "three/webgpu";

import { retirePreviewOutput, type PreviewResources } from "./gpu-preview-resources";
import {
  addLight,
  applyTransform,
  createMaterial,
  createPrimitiveGeometry,
  disposeObject3D,
  GlbAssetCache,
  ModelBudget,
  updateMaterial,
} from "./gpu-scene3d-assets";
import { sceneDevice } from "./gpu-scene3d-device";
import { resolveCamera } from "./gpu-scene3d-math";
import type { Gpu3DPrimitiveObject, Gpu3DSceneSpec } from "./gpu-scene3d-types";

export { ModelBudget };

declare const GPUTextureUsage: {
  readonly COPY_DST: GPUTextureUsageFlags;
  readonly TEXTURE_BINDING: GPUTextureUsageFlags;
};

interface Primitive {
  readonly geometryKey: string;
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
}

// Three writes a single device property during async init. Serialize that handoff
// across previews so no renderer captures another's handler as its own.
const initializing = new WeakMap<GPUDevice, Promise<void>>();

export class GpuScene3DRenderer {
  private readonly preview: PreviewResources | undefined;
  private detach: (() => void) | undefined;
  private target: (NonNullable<Gpu3DSceneSpec["preview"]> & { release(): void }) | undefined;
  private boundDevice: GPUDevice | undefined;
  private deviceError: GPUDevice["onuncapturederror"] = null;
  private readonly lifetime = new AbortController();
  private canvas: OffscreenCanvas | undefined;
  private gpuContext: GPUCanvasContext | undefined;
  private renderer: THREE.WebGPURenderer | undefined;
  private outputTexture: GPUTexture | undefined;
  private outputWidth = 0;
  private outputHeight = 0;
  private outputFormat: GPUTextureFormat | undefined;
  private studioEnvironment: THREE.CubeRenderTarget | undefined;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  private readonly lightGroup = new THREE.Group();
  private readonly primitiveGroup = new THREE.Group();
  private readonly glbGroup = new THREE.Group();
  private readonly glbCache: GlbAssetCache;
  private readonly primitives = new Map<string, Primitive>();
  private readonly activePrimitives = new Set<string>();
  private lightSignature: string | undefined;
  private pending: Promise<GPUTexture> | undefined;
  private disposePromise: Promise<void> | undefined;

  constructor(budget?: ModelBudget) {
    this.preview = budget?.preview;
    this.glbCache = new GlbAssetCache(budget);
    this.scene.add(this.lightGroup, this.primitiveGroup, this.glbGroup);
  }

  retainModels(spec: Gpu3DSceneSpec): void {
    this.glbCache.retain(spec.objects);
  }

  private destroyOutput() {
    if (!this.outputTexture) return;
    retirePreviewOutput(this.outputTexture);
    this.outputTexture.destroy();
    this.outputTexture = undefined;
  }

  private async releaseRenderer(): Promise<void> {
    this.detach?.();
    this.detach = undefined;

    if (this.deviceError)
      this.boundDevice?.removeEventListener("uncapturederror", this.deviceError);
    this.deviceError = null;
    this.destroyOutput();
    this.scene.environment = null;
    this.studioEnvironment?.dispose();
    this.studioEnvironment = undefined;
    disposeObject3D(this.lightGroup);
    this.lightGroup.clear();
    this.lightSignature = undefined;

    try {
      await this.renderer?.dispose();
    } finally {
      this.gpuContext?.unconfigure();
      this.renderer = undefined;
      this.boundDevice = undefined;
      this.canvas = undefined;
      this.gpuContext = undefined;
    }
  }

  private async ensureRenderer(targetDevice: GPUDevice, width: number, height: number) {
    if (this.boundDevice === targetDevice && this.renderer && this.canvas && this.gpuContext) {
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.renderer.setSize(width, height, false);
      }

      return { renderer: this.renderer, gpuContext: this.gpuContext };
    }

    if (this.renderer) await this.releaseRenderer();

    const canvas = new OffscreenCanvas(width, height);
    const gpuContext = canvas.getContext("webgpu");

    if (!gpuContext || !("configure" in gpuContext))
      throw new Error("WebGPU canvas context unavailable for 3D scene");

    const view = this.preview && sceneDevice(targetDevice, gpuContext);
    this.detach = view?.dispose;

    const renderer = new THREE.WebGPURenderer({
      canvas,
      device: view?.device ?? targetDevice,
      ...(view && { context: view.context }),
      alpha: true,
      antialias: true,
    });

    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;

    this.boundDevice = targetDevice;
    this.canvas = canvas;
    this.gpuContext = gpuContext;
    this.renderer = renderer;

    if (view) {
      await renderer.init();

      return { renderer, gpuContext };
    }

    const previous = initializing.get(targetDevice) ?? Promise.resolve();

    const setup = previous.then(async () => {
      this.lifetime.signal.throwIfAborted();
      const previousHandler = targetDevice.onuncapturederror;

      try {
        await renderer.init();
        const handler = targetDevice.onuncapturederror;

        if (handler && handler !== previousHandler) {
          this.deviceError = handler;
          targetDevice.addEventListener("uncapturederror", handler);
        }
      } finally {
        targetDevice.onuncapturederror = previousHandler;
      }
    });

    initializing.set(
      targetDevice,
      setup.catch(() => {}),
    );

    try {
      await setup;
    } catch (error) {
      await this.releaseRenderer();
      throw error;
    }

    return { renderer, gpuContext };
  }

  private syncEnvironment(renderer: THREE.WebGPURenderer, spec: Gpu3DSceneSpec): void {
    if (spec.environment === "none") {
      this.scene.environment = null;
      this.studioEnvironment?.dispose();
      this.studioEnvironment = undefined;
    } else {
      if (!this.studioEnvironment) {
        const pmrem = new THREE.PMREMGenerator(renderer);
        const room = new RoomEnvironment();

        try {
          this.studioEnvironment = pmrem.fromScene(room, 0.04);
        } finally {
          room.dispose();
          pmrem.dispose();
        }
      }

      this.scene.environment = this.studioEnvironment.texture;
    }

    const background = spec.background ?? "transparent";

    if (background === "transparent") {
      this.scene.background = null;
      renderer.setClearColor(0x000000, 0);
    } else {
      this.scene.background = new THREE.Color(background);
      renderer.setClearColor(background, 1);
    }

    renderer.toneMappingExposure = spec.toneMappingExposure ?? 1;
  }

  private syncCamera(spec: Gpu3DSceneSpec): void {
    const resolved = resolveCamera(spec.camera);
    this.camera.fov = resolved.fov;
    this.camera.aspect = spec.width / spec.height;
    this.camera.near = resolved.near;
    this.camera.far = resolved.far;
    this.camera.up.set(...resolved.up);
    this.camera.position.set(...resolved.position);
    this.camera.lookAt(...resolved.target);
    this.camera.updateProjectionMatrix();
  }

  private syncLights(spec: Gpu3DSceneSpec): void {
    const lights = spec.lights ?? [];
    const signature = JSON.stringify(spec.preview ? [spec.preview.shadowScale, lights] : lights);

    if (signature === this.lightSignature) return;

    disposeObject3D(this.lightGroup);
    this.lightGroup.clear();

    for (const light of lights) addLight(this.lightGroup, light, spec.preview?.shadowScale);

    this.lightSignature = signature;
  }

  private syncPrimitive(spec: Gpu3DPrimitiveObject, key: string): void {
    this.activePrimitives.add(key);
    const geometryKey = `${spec.shape}:${spec.size?.join(",") ?? "1,1,1"}`;
    const current = this.primitives.get(key);
    let mesh: Primitive["mesh"];

    if (current?.geometryKey === geometryKey) {
      mesh = current.mesh;
      updateMaterial(mesh.material, spec.material);
    } else {
      if (current) {
        current.mesh.removeFromParent();
        disposeObject3D(current.mesh);
      }

      mesh = new THREE.Mesh(
        createPrimitiveGeometry(spec.shape, spec.size),
        createMaterial(spec.material),
      );
      this.primitives.set(key, { geometryKey, mesh });
      this.primitiveGroup.add(mesh);
    }

    mesh.castShadow = spec.castShadow ?? false;
    mesh.receiveShadow = spec.receiveShadow ?? false;
    applyTransform(mesh, spec);
  }

  private async syncObjects(spec: Gpu3DSceneSpec, signal: AbortSignal): Promise<void> {
    this.activePrimitives.clear();
    this.retainModels(spec);

    for (const [index, object] of spec.objects.entries()) {
      if (object.kind === "primitive") {
        this.syncPrimitive(object, object.id ?? `primitive:${index}`);
      } else {
        const wrapper = await this.glbCache.sync(object, signal);

        if (wrapper.parent !== this.glbGroup) this.glbGroup.add(wrapper);
      }
    }

    for (const [key, { mesh }] of this.primitives) {
      if (this.activePrimitives.has(key)) continue;

      mesh.removeFromParent();
      disposeObject3D(mesh);
      this.primitives.delete(key);
    }
  }

  private copyOutput(device: GPUDevice, source: GPUTexture): GPUTexture {
    const { width, height, format } = source;
    const size = { width, height, depthOrArrayLayers: 1 };

    if (
      !this.outputTexture ||
      width !== this.outputWidth ||
      height !== this.outputHeight ||
      format !== this.outputFormat
    ) {
      this.destroyOutput();
      this.outputTexture = device.createTexture({
        size,
        format,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.outputWidth = width;
      this.outputHeight = height;
      this.outputFormat = format;
    }

    const encoder = device.createCommandEncoder();
    encoder.copyTextureToTexture({ texture: source }, { texture: this.outputTexture }, size);
    device.queue.submit([encoder.finish()]);

    return this.outputTexture;
  }

  private async render(
    spec: Gpu3DSceneSpec,
    targetDevice: GPUDevice,
    signal: AbortSignal,
  ): Promise<GPUTexture> {
    signal.throwIfAborted();

    const size = spec.preview;

    if (
      this.preview &&
      size &&
      (this.target?.width !== size.width ||
        this.target.height !== size.height ||
        this.target.bytes !== size.bytes ||
        this.target.shadowScale !== size.shadowScale)
    ) {
      this.target?.release();
      this.target = { ...size, release: this.preview.reserve("scene", size.bytes) };
    }

    const { renderer, gpuContext } = await this.ensureRenderer(
      targetDevice,
      size?.width ?? spec.width,
      size?.height ?? spec.height,
    );

    signal.throwIfAborted();
    this.syncEnvironment(renderer, spec);
    this.syncCamera(spec);
    this.syncLights(spec);
    await this.syncObjects(spec, signal);
    signal.throwIfAborted();
    renderer.render(this.scene, this.camera);

    return this.copyOutput(targetDevice, gpuContext.getCurrentTexture());
  }

  /** The returned texture belongs to this renderer and is reused on subsequent frames. */
  async renderToTexture(
    spec: Gpu3DSceneSpec,
    targetDevice: GPUDevice,
    signal?: AbortSignal,
  ): Promise<GPUTexture> {
    if (this.disposePromise) throw new Error("3D scene renderer disposed");

    if (this.pending) throw new Error("3D scene renderer is busy");

    this.pending = this.render(
      spec,
      targetDevice,
      signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
    );

    try {
      return await this.pending;
    } finally {
      this.pending = undefined;
    }
  }

  dispose(): Promise<void> {
    this.lifetime.abort();
    this.disposePromise ??= this.teardown();

    return this.disposePromise;
  }

  private async teardown(): Promise<void> {
    try {
      await this.pending;
    } catch {
      // The render caller already receives this failure.
    }

    try {
      disposeObject3D(this.primitiveGroup);
      this.primitives.clear();
      this.primitiveGroup.clear();
      this.glbCache.dispose();
      this.glbGroup.clear();
      this.activePrimitives.clear();
      this.scene.clear();
    } finally {
      try {
        await this.releaseRenderer();
      } finally {
        this.target?.release();
        this.target = undefined;
      }
    }
  }
}
