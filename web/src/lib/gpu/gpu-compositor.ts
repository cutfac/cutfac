import { createDedicatedGpuDevice, GpuBitmapTextureCache, readAdapterInfo } from "./gpu-device";
import {
  BLUR_UNIFORM_BYTES,
  POSTFX_UNIFORM_BYTES,
  QUAD_UNIFORM_BYTES,
  RECT_UNIFORM_BYTES,
  computeFitTransform,
  computeFitUvRect,
  hasActivePostFx,
  packBlurUniforms,
  packPostFxUniforms,
  packQuadUniforms,
  packRectUniforms,
  planDualKawaseChain,
} from "./gpu-math";
import {
  BLUR_DOWNSAMPLE_WGSL,
  BLUR_UPSAMPLE_WGSL,
  POSTFX_WGSL,
  QUAD_EXTERNAL_WGSL,
  QUAD_TEXTURE_WGSL,
  SDF_RECT_WGSL,
} from "./gpu-shaders";
import type { GpuAdapterSummary, GpuFrameSpec, GpuLayerSpec } from "./gpu-types";

// TS 7.0.2 omits these WebGPU IDL namespaces, not the underlying flag types.
declare const GPUTextureUsage: {
  readonly COPY_SRC: GPUTextureUsageFlags;
  readonly COPY_DST: GPUTextureUsageFlags;
  readonly TEXTURE_BINDING: GPUTextureUsageFlags;
  readonly RENDER_ATTACHMENT: GPUTextureUsageFlags;
};

declare const GPUBufferUsage: {
  readonly UNIFORM: GPUBufferUsageFlags;
  readonly COPY_DST: GPUBufferUsageFlags;
};

declare const GPUShaderStage: {
  readonly VERTEX: GPUShaderStageFlags;
  readonly FRAGMENT: GPUShaderStageFlags;
};

export interface GpuCompositorOptions {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly device?: GPUDevice;
  readonly adapterInfo?: GpuAdapterSummary;
  readonly format?: GPUTextureFormat;
  readonly textureBudgetBytes?: number;
  readonly onDeviceLost?: (info: GPUDeviceLostInfo) => void;
}

const blend: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" };

function pipeline(
  device: GPUDevice,
  format: GPUTextureFormat,
  code: string,
  size: number,
  kind: "rect" | "texture" | "external" | "screen",
): Pipeline {
  const entries: GPUBindGroupLayoutEntry[] = [
    {
      binding: 0,
      visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
      buffer: { hasDynamicOffset: true, minBindingSize: size },
    },
  ];

  if (kind !== "rect") {
    entries.push({ binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} });
    const input = { binding: 2, visibility: GPUShaderStage.FRAGMENT };
    entries.push(
      kind === "external" ? { ...input, externalTexture: {} } : { ...input, texture: {} },
    );
  }

  const layout = device.createBindGroupLayout({ entries });
  const module = device.createShaderModule({ code });
  const target: GPUColorTargetState = { format };

  if (kind !== "screen") target.blend = { color: blend, alpha: blend };

  const render = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module, entryPoint: "vs" },
    fragment: { module, entryPoint: "fs", targets: [target] },
    primitive: { topology: kind === "screen" ? "triangle-list" : "triangle-strip" },
  });

  return { render, layout, size, vertices: kind === "screen" ? 3 : 4 };
}

interface Pipeline {
  readonly render: GPURenderPipeline;
  readonly layout: GPUBindGroupLayout;
  readonly size: number;
  readonly vertices: 3 | 4;
}

function beginPass(
  encoder: GPUCommandEncoder,
  view: GPUTextureView,
  clearValue: GPUColor = { r: 0, g: 0, b: 0, a: 0 },
) {
  return encoder.beginRenderPass({
    colorAttachments: [{ view, clearValue, loadOp: "clear", storeOp: "store" }],
  });
}

export class GpuCompositor {
  private readonly stride: number;
  private disposed = false;
  private lost = false;
  private readonly cache: GpuBitmapTextureCache;
  private readonly sampler: GPUSampler;
  private readonly external: Pipeline;
  private readonly texture: Pipeline;
  private readonly rect: Pipeline;
  private readonly post: Pipeline;
  private readonly down: Pipeline;
  private readonly up: Pipeline;
  private readonly targets = new Map<number, GPUTexture>();
  private readonly transient: GPUTexture[] = [];
  private readonly videoSurfaces: OffscreenCanvasRenderingContext2D[] = [];
  private videos = 0;
  private buffer: GPUBuffer | undefined;
  private data = new Float32Array(0);
  private offset = 0;

  get isLost(): boolean {
    return this.lost;
  }

  private constructor(
    private readonly options: GpuCompositorOptions,
    private readonly context: GPUCanvasContext,
    readonly device: GPUDevice,
    readonly adapterInfo: GpuAdapterSummary,
    readonly format: GPUTextureFormat,
  ) {
    this.stride = Math.max(256, this.device.limits.minUniformBufferOffsetAlignment);
    this.cache = new GpuBitmapTextureCache(options.textureBudgetBytes);
    this.sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });
    this.external = pipeline(device, format, QUAD_EXTERNAL_WGSL, QUAD_UNIFORM_BYTES, "external");
    this.texture = pipeline(device, format, QUAD_TEXTURE_WGSL, QUAD_UNIFORM_BYTES, "texture");
    this.rect = pipeline(device, format, SDF_RECT_WGSL, RECT_UNIFORM_BYTES, "rect");
    this.post = pipeline(device, format, POSTFX_WGSL, POSTFX_UNIFORM_BYTES, "screen");
    this.down = pipeline(device, format, BLUR_DOWNSAMPLE_WGSL, BLUR_UNIFORM_BYTES, "screen");
    this.up = pipeline(device, format, BLUR_UPSAMPLE_WGSL, BLUR_UNIFORM_BYTES, "screen");
    context.configure({
      device,
      format,
      alphaMode: "premultiplied",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
  }

  static async create(options: GpuCompositorOptions): Promise<GpuCompositor | undefined> {
    const handle = options.device ? undefined : await createDedicatedGpuDevice();
    const device = options.device ?? handle?.device;

    if (!device) return;
    let compositor: GpuCompositor | undefined;

    try {
      const context = options.canvas.getContext("webgpu");

      if (!context || !("configure" in context)) throw new Error("WebGPU canvas unavailable");

      const format =
        options.format ?? handle?.preferredFormat ?? navigator.gpu.getPreferredCanvasFormat();

      const info =
        options.adapterInfo ?? handle?.adapterInfo ?? readAdapterInfo(device.adapterInfo);

      device.pushErrorScope("validation");
      let validation: GPUError | null;

      try {
        compositor = new GpuCompositor(options, context, device, info, format);
      } finally {
        validation = await device.popErrorScope();
      }

      if (validation) throw validation;
      const ref = new WeakRef(compositor);
      void device.lost.then((loss) => {
        const owner = ref.deref();

        if (owner && !owner.disposed) {
          owner.lost = true;
          owner.options.onDeviceLost?.(loss);
        }
      });

      return compositor;
    } catch {
      if (compositor) compositor.dispose();
      else handle?.device.destroy();

      return;
    }
  }

  private reserve(count: number) {
    this.offset = 0;

    if (this.buffer && this.buffer.size >= count * this.stride) return;
    this.buffer?.destroy();
    const size = this.stride * 2 ** Math.ceil(Math.log2(Math.max(16, count)));
    this.buffer = this.device.createBuffer({
      size,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.data = new Float32Array(size / 4);
  }

  private slot() {
    return this.data.subarray(this.offset / 4, (this.offset + this.stride) / 4);
  }

  private draw(
    pass: GPURenderPassEncoder,
    program: Pipeline,
    input?: GPUTextureView | GPUExternalTexture,
  ) {
    const buffer = this.buffer;

    if (!buffer) throw new Error("Missing GPU uniform buffer");
    const entries: GPUBindGroupEntry[] = [{ binding: 0, resource: { buffer, size: program.size } }];

    if (input)
      entries.push({ binding: 1, resource: this.sampler }, { binding: 2, resource: input });
    const group = this.device.createBindGroup({ layout: program.layout, entries });
    pass.setPipeline(program.render);
    pass.setBindGroup(0, group, [this.offset]);
    pass.draw(program.vertices);
    this.offset += this.stride;
  }

  private target(level: number, width: number, height: number) {
    let texture = this.targets.get(level);

    if (!texture || texture.width !== width || texture.height !== height) {
      texture?.destroy();
      texture = this.device.createTexture({
        size: [width, height],
        format: this.format,
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC,
      });
      this.targets.set(level, texture);
    }

    return texture.createView();
  }

  // Chromium's external-texture path does not match drawImage's HDR tone mapping or BT.601 conversion.
  private convertVideo(source: HTMLVideoElement | VideoFrame, width: number, height: number) {
    const index = this.videos++;

    const ctx =
      this.videoSurfaces[index] ??
      new OffscreenCanvas(width, height).getContext("2d", { colorSpace: "srgb" });

    if (!ctx) throw new Error("Video color conversion unavailable");
    this.videoSurfaces[index] = ctx;
    const { canvas } = ctx;

    if (canvas.width !== width) canvas.width = width;

    if (canvas.height !== height) canvas.height = height;
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(source, 0, 0, width, height);

    return this.cache.getOrUpload(this.device, canvas).createView();
  }

  private sample(layer: Exclude<GpuLayerSpec, { kind: "rect" }>) {
    if (layer.kind === "video") {
      const { source } = layer;

      if ("readyState" in source && source.readyState < source.HAVE_CURRENT_DATA) return undefined;

      const width = "videoWidth" in source ? source.videoWidth : source.displayWidth;
      const height = "videoHeight" in source ? source.videoHeight : source.displayHeight;

      if (width <= 0 || height <= 0) return undefined;

      if (layer.colorConversion === "canvas") {
        const input = this.convertVideo(source, width, height);

        return { width, height, input, program: this.texture, premultiplied: true };
      }

      try {
        const input = this.device.importExternalTexture({ source });

        return { width, height, input, program: this.external, premultiplied: false };
      } catch {
        let texture: GPUTexture | undefined;

        try {
          texture = this.device.createTexture({
            size: [width, height],
            format: "rgba8unorm",
            usage:
              GPUTextureUsage.COPY_DST |
              GPUTextureUsage.TEXTURE_BINDING |
              GPUTextureUsage.RENDER_ATTACHMENT,
          });

          this.device.queue.copyExternalImageToTexture(
            { source },
            { texture, premultipliedAlpha: true },
            [width, height],
          );

          const input = texture.createView();
          this.transient.push(texture);

          return { width, height, input, program: this.texture, premultiplied: true };
        } catch {
          texture?.destroy();

          return undefined;
        }
      }
    }

    if (layer.kind === "bitmap") {
      const { source } = layer;
      const width = "naturalWidth" in source ? source.naturalWidth : source.width;
      const height = "naturalHeight" in source ? source.naturalHeight : source.height;

      if (width <= 0 || height <= 0) return undefined;
    }

    const texture =
      layer.kind === "bitmap"
        ? this.cache.getOrUpload(this.device, layer.source, layer.cacheKey)
        : layer.texture;

    const input =
      layer.kind === "texture" ? (layer.view ?? texture.createView()) : texture.createView();

    return {
      width: texture.width,
      height: texture.height,
      input,
      program: this.texture,
      premultiplied: true,
    };
  }

  private layer(pass: GPURenderPassEncoder, layer: GpuLayerSpec, spec: GpuFrameSpec) {
    if (
      layer.transform.width <= 0 ||
      layer.transform.height <= 0 ||
      (layer.transform.opacity ?? 1) <= 0
    )
      return;

    if (layer.kind === "rect") {
      packRectUniforms(layer, spec.width, spec.height, this.slot());
      this.draw(pass, this.rect);

      return;
    }

    const sample = this.sample(layer);

    if (!sample) throw new Error(`Unavailable ${layer.kind} source`);
    const { width, height, input, program, premultiplied } = sample;
    const { transform, fit = "cover", srcRect } = layer;
    const fitted = computeFitTransform(width, height, transform, fit, srcRect);
    const uv = computeFitUvRect(width, height, transform.width, transform.height, fit, srcRect);
    packQuadUniforms(
      fitted,
      spec.width,
      spec.height,
      uv,
      layer.cornerRadius ?? 0,
      premultiplied,
      this.slot(),
    );
    this.draw(pass, program, input);
  }

  renderFrame(spec: GpuFrameSpec, targetWidth?: number, targetHeight?: number): boolean {
    const w = Math.floor(targetWidth ?? spec.width);
    const h = Math.floor(targetHeight ?? spec.height);

    if (
      this.disposed ||
      this.lost ||
      !Number.isFinite(spec.width) ||
      !Number.isFinite(spec.height) ||
      spec.width <= 0 ||
      spec.height <= 0 ||
      !Number.isFinite(w) ||
      !Number.isFinite(h) ||
      w <= 0 ||
      h <= 0
    )
      return false;
    this.cache.beginFrame();
    this.videos = 0;

    try {
      const { canvas } = this.options;

      if (canvas.width !== w) canvas.width = w;

      if (canvas.height !== h) canvas.height = h;
      const fx = hasActivePostFx(spec.postFx);
      const rawRadius = spec.postFx?.blur?.radius ?? 0;

      const scaledRadius =
        rawRadius > 0 ? rawRadius * Math.min(w / spec.width, h / spec.height) : 0;

      const chain = planDualKawaseChain(w, h, scaledRadius);
      this.reserve(spec.layers.length + chain.length + 1);
      const encoder = this.device.createCommandEncoder();
      const output = this.context.getCurrentTexture().createView();
      let src = fx ? this.target(0, w, h) : output;
      const [r, g, b, a] = spec.background;
      const scene = beginPass(encoder, src, { r: r * a, g: g * a, b: b * a, a });

      for (const layer of spec.layers) this.layer(scene, layer, spec);
      scene.end();

      if (fx) {
        for (const step of chain) {
          const dst = this.target(step.dstLevel, step.dstWidth, step.dstHeight);
          const pass = beginPass(encoder, dst);
          packBlurUniforms(step, this.slot());
          this.draw(pass, step.direction === "down" ? this.down : this.up, src);
          pass.end();
          src = dst;
        }

        const post = beginPass(encoder, output);
        packPostFxUniforms(spec.postFx, w, h, this.slot());
        this.draw(post, this.post, src);
        post.end();
      }

      if (this.buffer && this.offset)
        this.device.queue.writeBuffer(this.buffer, 0, this.data.buffer, 0, this.offset);
      this.device.queue.submit([encoder.finish()]);

      return true;
    } catch {
      return false;
    } finally {
      this.cache.endFrame();

      for (const texture of this.transient) texture.destroy();
      this.transient.length = 0;
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cache.dispose();

    for (const ctx of this.videoSurfaces) ctx.canvas.width = 0;
    this.videoSurfaces.length = 0;
    this.buffer?.destroy();
    this.buffer = undefined;
    this.data = new Float32Array(0);

    for (const target of this.targets.values()) target.destroy();
    this.targets.clear();
    this.context.unconfigure();

    if (!this.options.device) this.device.destroy();
  }
}
