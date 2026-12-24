export type GpuColor = readonly [number, number, number, number];

export type GpuTransform2D = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly anchorX?: number;
  readonly anchorY?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly rotation?: number;
  readonly opacity?: number;
};

export type GpuRectUv = {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
};

export type GpuFitMode = "cover" | "contain" | "stretch";

export type GpuLinearGradient = {
  readonly startColor: GpuColor;
  readonly endColor: GpuColor;
  readonly angleRad: number;
};

export type GpuBorder = { readonly width: number; readonly color: GpuColor };

export type GpuShadow = {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly blur: number;
  readonly color: GpuColor;
};

export type GpuBitmapSource = ImageBitmap | OffscreenCanvas | HTMLCanvasElement | HTMLImageElement;

type SampledLayer = {
  readonly transform: GpuTransform2D;
  readonly fit?: GpuFitMode;
  readonly cornerRadius?: number;
  readonly srcRect?: GpuRectUv;
};

export type GpuVideoLayer = SampledLayer & {
  readonly kind: "video";
  readonly source: VideoFrame | HTMLVideoElement;
  readonly colorConversion?: "canvas";
};

export type GpuBitmapLayer = SampledLayer & {
  readonly kind: "bitmap";
  readonly cacheKey?: string;
  readonly source: GpuBitmapSource;
};

export type GpuTextureLayer = SampledLayer & {
  readonly kind: "texture";
  readonly texture: GPUTexture;
  readonly view?: GPUTextureView;
};

export type GpuRectLayer = {
  readonly kind: "rect";
  readonly transform: GpuTransform2D;
  readonly fill: GpuColor;
  readonly gradient?: GpuLinearGradient;
  readonly cornerRadius?: number;
  readonly border?: GpuBorder;
  readonly shadow?: GpuShadow;
};

export type GpuLayerSpec = GpuVideoLayer | GpuBitmapLayer | GpuTextureLayer | GpuRectLayer;

export type GpuColorGrade = {
  readonly exposure?: number;
  readonly contrast?: number;
  readonly saturation?: number;
  readonly temperature?: number;
  readonly tint?: number;
  readonly vignette?: number;
};

export type GpuBlur = { readonly radius: number };

export type GpuPostFx = {
  readonly grade?: GpuColorGrade;
  readonly blur?: GpuBlur;
  readonly fade?: number;
};

export type GpuFrameSpec = {
  readonly width: number;
  readonly height: number;
  readonly background: GpuColor;
  readonly layers: readonly GpuLayerSpec[];
  readonly postFx?: GpuPostFx;
};

export type GpuAdapterSummary = {
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
  readonly isFallbackAdapter: boolean;
};

export type Affine2D = {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly tx: number;
  readonly ty: number;
};

export type BlurPassPlan = {
  readonly direction: "down" | "up";
  readonly srcWidth: number;
  readonly srcHeight: number;
  readonly dstWidth: number;
  readonly dstHeight: number;
  readonly offset: number;
  readonly srcLevel: number;
  readonly dstLevel: number;
};
