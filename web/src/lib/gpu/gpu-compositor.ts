import type { PreviewRole } from "../preview-priority.ts";
import { createDedicatedGpuDevice, readAdapterInfo, watchDeviceLoss } from "./gpu-device";
import { GpuFrameResources } from "./gpu-frame-resources";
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
import { pinPreviewOutputs, PreviewPressure, PreviewResources } from "./gpu-preview-resources";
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
  readonly previewRole?: PreviewRole;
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
  private readonly preview: PreviewResources | undefined;
  private readonly resources: GpuFrameResources;
  private unsubscribe: (() => void) | undefined;
  private configured = false;
  private blocked: PreviewPressure | undefined;
  private readonly sampler: GPUSampler;
  private readonly external: Pipeline;
  private readonly texture: Pipeline;
  private readonly rect: Pipeline;
  private readonly post: Pipeline;
  private readonly down: Pipeline;
  private readonly up: Pipeline;
  private buffer: GPUBuffer | undefined;
  private releaseUniforms: (() => void) | undefined;
  private data = new Float32Array(0);
  private offset = 0;

  get isLost(): boolean {
    return this.lost;
  }

  get pressure(): PreviewPressure | undefined {
    return this.blocked;
  }

  private constructor(
    private readonly options: GpuCompositorOptions,
    private readonly context: GPUCanvasContext,
    readonly device: GPUDevice,
    readonly adapterInfo: GpuAdapterSummary,
    readonly format: GPUTextureFormat,
  ) {
    this.stride = Math.max(256, this.device.limits.minUniformBufferOffsetAlignment);

    if (options.previewRole)
      this.preview = new PreviewResources(device, options.previewRole, () => this.clear());
    this.resources = new GpuFrameResources(
      device,
      options.canvas,
      format,
      this.preview,
      options.textureBudgetBytes,
    );
    this.sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });
    this.external = pipeline(device, format, QUAD_EXTERNAL_WGSL, QUAD_UNIFORM_BYTES, "external");
    this.texture = pipeline(device, format, QUAD_TEXTURE_WGSL, QUAD_UNIFORM_BYTES, "texture");
    this.rect = pipeline(device, format, SDF_RECT_WGSL, RECT_UNIFORM_BYTES, "rect");
    this.post = pipeline(device, format, POSTFX_WGSL, POSTFX_UNIFORM_BYTES, "screen");
    this.down = pipeline(device, format, BLUR_DOWNSAMPLE_WGSL, BLUR_UNIFORM_BYTES, "screen");
    this.up = pipeline(device, format, BLUR_UPSAMPLE_WGSL, BLUR_UNIFORM_BYTES, "screen");
    this.configure();
  }

  private configure() {
    this.context.configure({
      device: this.device,
      format: this.format,
      alphaMode: "premultiplied",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    this.configured = true;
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
      compositor.unsubscribe = watchDeviceLoss(device, (loss) => {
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
    this.buffer = undefined;
    this.releaseUniforms?.();
    const size = this.stride * 2 ** Math.ceil(Math.log2(Math.max(16, count)));
    this.releaseUniforms = this.preview?.reserve("frame", size * 2);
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

  private sample(layer: Exclude<GpuLayerSpec, { kind: "rect" }>, spec: GpuFrameSpec) {
    if (layer.kind === "video") {
      const { source } = layer;

      if ("readyState" in source && source.readyState < source.HAVE_CURRENT_DATA) return undefined;

      const width = "videoWidth" in source ? source.videoWidth : source.displayWidth;
      const height = "videoHeight" in source ? source.videoHeight : source.displayHeight;

      if (width <= 0 || height <= 0) return undefined;

      if (layer.colorConversion === "canvas") {
        const input = this.resources.convert(layer, spec, width, height);

        return { width, height, input, program: this.texture, premultiplied: true };
      }

      try {
        const input = this.device.importExternalTexture({ source });

        return { width, height, input, program: this.external, premultiplied: false };
      } catch {
        const input = this.resources.copyVideo(source, width, height);

        return input && { width, height, input, program: this.texture, premultiplied: true };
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
        ? this.resources.cache.getOrUpload(this.device, layer.source, layer.cacheKey)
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

    const sample = this.sample(layer, spec);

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
    this.blocked = undefined;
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
    let unpin: (() => void) | undefined;
    let recording = false;
    let submitted = false;

    try {
      if (this.preview) unpin = pinPreviewOutputs(spec.layers);
      this.preview?.begin();
      recording = true;
      this.resources.begin(w, h);

      if (!this.configured) this.configure();
      const fx = hasActivePostFx(spec.postFx);
      const rawRadius = spec.postFx?.blur?.radius ?? 0;

      const scaledRadius =
        rawRadius > 0 ? rawRadius * Math.min(w / spec.width, h / spec.height) : 0;

      const chain = planDualKawaseChain(w, h, scaledRadius);
      this.reserve(spec.layers.length + chain.length + 1);
      const encoder = this.device.createCommandEncoder();
      const output = this.context.getCurrentTexture().createView();
      let src = fx ? this.resources.target(0, w, h) : output;
      const [r, g, b, a] = spec.background;
      const scene = beginPass(encoder, src, { r: r * a, g: g * a, b: b * a, a });

      for (const layer of spec.layers) this.layer(scene, layer, spec);
      scene.end();

      if (fx) {
        for (const step of chain) {
          const dst = this.resources.target(step.dstLevel, step.dstWidth, step.dstHeight);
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
      submitted = true;

      return true;
    } catch (error) {
      if (error instanceof PreviewPressure) this.blocked = error;

      return false;
    } finally {
      if (recording) {
        this.resources.end();
        this.preview?.end(!submitted);
      }

      unpin?.();
    }
  }

  private clear() {
    this.resources.dispose();
    this.buffer?.destroy();
    this.buffer = undefined;
    this.releaseUniforms?.();
    this.releaseUniforms = undefined;
    this.data = new Float32Array(0);

    if (this.configured) this.context.unconfigure();
    this.configured = false;

    if (this.preview) this.options.canvas.width = 1;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.();

    if (this.preview) void this.preview.release().catch(() => {});
    else this.clear();

    if (!this.options.device) this.device.destroy();
  }
}
