import type {
  Affine2D,
  BlurPassPlan,
  GpuColor,
  GpuColorGrade,
  GpuFitMode,
  GpuPostFx,
  GpuRectLayer,
  GpuRectUv,
  GpuTransform2D,
} from "./gpu-types";

export const QUAD_UNIFORM_BYTES = 80;

export const RECT_UNIFORM_BYTES = 176;

export const POSTFX_UNIFORM_BYTES = 48;

export const BLUR_UNIFORM_BYTES = 32;

export const FULL_UV_RECT: GpuRectUv = { u0: 0, v0: 0, u1: 1, v1: 1 };

const transparent: GpuColor = [0, 0, 0, 0];

const epsilon = 1e-6;

export function computeAffine2D(transform: GpuTransform2D): Affine2D {
  const {
    x,
    y,
    width,
    height,
    anchorX = 0.5,
    anchorY = 0.5,
    scaleX = 1,
    scaleY = 1,
    rotation = 0,
  } = transform;

  if (rotation === 0 && scaleX === 1 && scaleY === 1) {
    return { a: 1, b: 0, c: 0, d: 1, tx: x, ty: y };
  }

  const ax = width * anchorX;
  const ay = height * anchorY;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const a = cos * scaleX;
  const b = sin * scaleX;
  const c = -sin * scaleY;
  const d = cos * scaleY;

  return { a, b, c, d, tx: x + ax - a * ax - c * ay, ty: y + ay - b * ax - d * ay };
}

export function applyAffine2D(matrix: Affine2D, lx: number, ly: number): readonly [number, number] {
  const { a, b, c, d, tx, ty } = matrix;

  return [a * lx + c * ly + tx, b * lx + d * ly + ty];
}

function fitRatio(
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number,
  rect: GpuRectUv,
) {
  const du = rect.u1 - rect.u0;
  const dv = rect.v1 - rect.v0;

  if (srcWidth <= 0 || srcHeight <= 0 || dstWidth <= 0 || dstHeight <= 0 || du <= 0 || dv <= 0)
    return 1;

  return (srcWidth * du) / (srcHeight * dv) / (dstWidth / dstHeight);
}

function insetAxis(start: number, end: number, pixels: number): readonly [number, number] {
  const half = 0.5 / pixels;

  if (end - start > 2 * half) return [start + half, end - half];
  const mid = (start + end) / 2;

  return [mid, mid];
}

export function computeFitUvRect(
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number,
  fit: GpuFitMode,
  srcRect?: GpuRectUv,
): GpuRectUv {
  const base = srcRect ?? FULL_UV_RECT;
  const ratio = fit === "cover" ? fitRatio(srcWidth, srcHeight, dstWidth, dstHeight, base) : 1;
  const dx = ((base.u1 - base.u0) * Math.max(0, 1 - 1 / ratio)) / 2;
  const dy = ((base.v1 - base.v0) * Math.max(0, 1 - ratio)) / 2;

  const fitted =
    ratio === 1
      ? base
      : {
          u0: base.u0 + dx,
          u1: base.u1 - dx,
          v0: base.v0 + dy,
          v1: base.v1 - dy,
        };

  if (!srcRect || !(srcWidth > 0 && srcHeight > 0)) return fitted;
  const [u0, u1] = insetAxis(fitted.u0, fitted.u1, srcWidth);
  const [v0, v1] = insetAxis(fitted.v0, fitted.v1, srcHeight);

  return { u0, u1, v0, v1 };
}

export function computeFitTransform(
  srcWidth: number,
  srcHeight: number,
  transform: GpuTransform2D,
  fit: GpuFitMode,
  srcRect: GpuRectUv = FULL_UV_RECT,
): GpuTransform2D {
  if (fit !== "contain") return transform;
  const ratio = fitRatio(srcWidth, srcHeight, transform.width, transform.height, srcRect);

  if (ratio === 1) return transform;
  const width = transform.width * Math.min(1, ratio);
  const height = transform.height * Math.min(1, 1 / ratio);
  const dx = (transform.width - width) / 2;
  const dy = (transform.height - height) / 2;

  return {
    ...transform,
    width,
    height,
    x: transform.x + dx,
    y: transform.y + dy,
    ...(transform.anchorX !== undefined && {
      anchorX: (transform.width * transform.anchorX - dx) / width,
    }),
    ...(transform.anchorY !== undefined && {
      anchorY: (transform.height * transform.anchorY - dy) / height,
    }),
  };
}

export function isNeutralColorGrade(grade: GpuColorGrade | undefined): boolean {
  return (
    Math.abs(grade?.exposure ?? 0) <= epsilon &&
    Math.abs((grade?.contrast ?? 1) - 1) <= epsilon &&
    Math.abs((grade?.saturation ?? 1) - 1) <= epsilon &&
    Math.abs(grade?.temperature ?? 0) <= epsilon &&
    Math.abs(grade?.tint ?? 0) <= epsilon &&
    Math.abs(grade?.vignette ?? 0) <= epsilon
  );
}

export function hasActivePostFx(postFx: GpuPostFx | undefined): boolean {
  return (
    !isNeutralColorGrade(postFx?.grade) ||
    (postFx?.blur?.radius ?? 0) > 0 ||
    (postFx?.fade ?? 1) < 1 - epsilon
  );
}

export function planDualKawaseChain(
  width: number,
  height: number,
  radius: number,
): readonly BlurPassPlan[] {
  if (
    !Number.isFinite(radius) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    radius <= 0 ||
    width <= 0 ||
    height <= 0
  )
    return [];
  const levels = Math.min(6, Math.max(1, Math.ceil(Math.log2(Math.max(1, radius)))));
  const offset = Math.max(0.5, radius / (1 << levels));
  const down: BlurPassPlan[] = [];
  const up: BlurPassPlan[] = [];
  let srcWidth = width;
  let srcHeight = height;

  for (let srcLevel = 0; srcLevel < levels; srcLevel++) {
    const dstLevel = srcLevel + 1;
    const dstWidth = Math.max(1, Math.floor(srcWidth / 2));
    const dstHeight = Math.max(1, Math.floor(srcHeight / 2));
    down.push({
      direction: "down",
      srcWidth,
      srcHeight,
      dstWidth,
      dstHeight,
      srcLevel,
      dstLevel,
      offset,
    });
    up.push({
      direction: "up",
      srcWidth: dstWidth,
      srcHeight: dstHeight,
      dstWidth: srcWidth,
      dstHeight: srcHeight,
      srcLevel: dstLevel,
      dstLevel: srcLevel,
      offset,
    });
    srcWidth = dstWidth;
    srcHeight = dstHeight;
  }

  return down.concat(up.toReversed());
}

export function computeRectShadowPadding(
  layer: GpuRectLayer,
): readonly [number, number, number, number] {
  const { offsetX = 0, offsetY = 0, blur = 0 } = layer.shadow ?? {};

  const margin =
    2 + Math.ceil(Math.max(0, layer.border?.width ?? 0)) + Math.ceil(3 * Math.max(0, blur));

  return [
    margin + Math.ceil(Math.max(0, -offsetX)),
    margin + Math.ceil(Math.max(0, -offsetY)),
    margin + Math.ceil(Math.max(0, offsetX)),
    margin + Math.ceil(Math.max(0, offsetY)),
  ];
}

function packTransform(
  transform: GpuTransform2D,
  canvasWidth: number,
  canvasHeight: number,
  cornerRadius: number,
  out: Float32Array,
) {
  const { a, b, c, d, tx, ty } = computeAffine2D(transform);
  out.set([
    a,
    c,
    tx,
    canvasWidth,
    b,
    d,
    ty,
    canvasHeight,
    transform.width,
    transform.height,
    cornerRadius,
    transform.opacity ?? 1,
  ]);
}

export function packQuadUniforms(
  transform: GpuTransform2D,
  canvasWidth: number,
  canvasHeight: number,
  uvRect: GpuRectUv,
  cornerRadius: number,
  premultiplied: boolean,
  out: Float32Array = new Float32Array(QUAD_UNIFORM_BYTES / 4),
): Float32Array {
  packTransform(transform, canvasWidth, canvasHeight, cornerRadius, out);
  out.set([uvRect.u0, uvRect.v0, uvRect.u1, uvRect.v1, premultiplied ? 1 : 0, 0, 0, 0], 12);

  return out;
}

export function packRectUniforms(
  layer: GpuRectLayer,
  canvasWidth: number,
  canvasHeight: number,
  out: Float32Array = new Float32Array(RECT_UNIFORM_BYTES / 4),
): Float32Array {
  const { transform, fill, gradient, border, shadow } = layer;
  const angle = gradient?.angleRad ?? 0;
  packTransform(transform, canvasWidth, canvasHeight, layer.cornerRadius ?? 0, out);
  out.set(computeRectShadowPadding(layer), 12);
  out.set(fill, 16);
  out.set(gradient?.startColor ?? fill, 20);
  out.set(gradient?.endColor ?? fill, 24);
  out.set([gradient ? 1 : 0, Math.cos(angle), Math.sin(angle), 0], 28);
  out.set(border?.color ?? transparent, 32);
  out.set([border?.width ?? 0, shadow?.offsetX ?? 0, shadow?.offsetY ?? 0, shadow?.blur ?? 0], 36);
  out.set(shadow?.color ?? transparent, 40);

  return out;
}

export function packPostFxUniforms(
  postFx: GpuPostFx | undefined,
  width: number,
  height: number,
  out: Float32Array = new Float32Array(POSTFX_UNIFORM_BYTES / 4),
): Float32Array {
  const grade = postFx?.grade;
  out.set([
    grade?.exposure ?? 0,
    grade?.contrast ?? 1,
    grade?.saturation ?? 1,
    grade?.vignette ?? 0,
    grade?.temperature ?? 0,
    grade?.tint ?? 0,
    postFx?.fade ?? 1,
    0,
    width,
    height,
    width > 0 ? 1 / width : 0,
    height > 0 ? 1 / height : 0,
  ]);

  return out;
}

export function packBlurUniforms(
  pass: BlurPassPlan,
  out: Float32Array = new Float32Array(BLUR_UNIFORM_BYTES / 4),
): Float32Array {
  const { srcWidth, srcHeight, dstWidth, dstHeight, offset } = pass;
  out.set([1 / srcWidth, 1 / srcHeight, offset, 0, srcWidth, srcHeight, dstWidth, dstHeight]);

  return out;
}

function channel(value: string, scale: number) {
  const normalized = value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : Number(value) / scale;

  return Math.max(0, Math.min(1, normalized));
}

export function parseCssColor(css: string): GpuColor {
  const text = css.trim().toLowerCase();

  if (text === "transparent") return transparent;

  if (text === "white") return [1, 1, 1, 1];

  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(text)) {
    const raw = text.slice(1);
    const hex = raw.length <= 4 ? raw.replace(/./g, "$&$&") : raw;
    const byte = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16) / 255;

    return [byte(0), byte(2), byte(4), hex.length === 8 ? byte(6) : 1];
  }

  const body = /^rgba?\(([^()]*)\)$/.exec(text)?.[1]?.trim();

  if (body) {
    const parts = body.includes(",")
      ? body.split(/\s*,\s*/)
      : body.replace(/\s*\/\s*/, " ").split(/\s+/);

    const [r, g, b, a = "1"] = parts;

    if (
      r &&
      g &&
      b &&
      parts.length <= 4 &&
      parts.every((part) => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?$/.test(part))
    ) {
      return [channel(r, 255), channel(g, 255), channel(b, 255), channel(a, 1)];
    }
  }

  return [0, 0, 0, 1];
}
