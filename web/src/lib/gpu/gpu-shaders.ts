const layerMath = `
struct LayerVertex {
  @builtin(position) position: vec4f,
  @location(0) local: vec2f,
  @location(1) uv: vec2f,
}

fn corner(i: u32) -> vec2f {
  return vec2f(f32(i & 1u), f32(i >> 1u));
}

fn ndc(p: vec2f, rowX: vec4f, rowY: vec4f) -> vec4f {
  let point = vec3f(p, 1.0);
  let x = dot(rowX.xyz, point) / rowX.w;
  let y = dot(rowY.xyz, point) / rowY.w;
  return vec4f(2.0*x - 1.0, 1.0 - 2.0*y, 0.0, 1.0);
}

fn boxDistance(p: vec2f, geometry: vec4f) -> f32 {
  let halfSize = geometry.xy * 0.5;
  let r = clamp(geometry.z, 0.0, min(halfSize.x, halfSize.y));
  let q = abs(p - halfSize) - halfSize + vec2f(r);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

fn coverage(d: f32, aa: f32) -> f32 {
  return 1.0 - smoothstep(-aa, aa, d);
}
`;

function quadShader(textureType: string, sampleFunction: string) {
  return `${layerMath}
struct Quad {
  rowX: vec4f,
  rowY: vec4f,
  geometry: vec4f,
  uvRect: vec4f,
  flags: vec4f,
}
@group(0) @binding(0) var<uniform> u: Quad;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var image: ${textureType};

@vertex fn vs(@builtin(vertex_index) i: u32) -> LayerVertex {
  let t = corner(i);
  let p = t * u.geometry.xy;
  return LayerVertex(ndc(p, u.rowX, u.rowY), p, mix(u.uvRect.xy, u.uvRect.zw, t));
}

@fragment fn fs(v: LayerVertex) -> @location(0) vec4f {
  let color = ${sampleFunction}(image, linearSampler, v.uv);
  let rgb = select(color.rgb * color.a, color.rgb, u.flags.x > 0.0);
  let d = boxDistance(v.local, u.geometry);
  let mask = coverage(d, max(0.5 * fwidth(d), 0.0001));
  return vec4f(rgb, color.a) * mask * clamp(u.geometry.w, 0.0, 1.0);
}
`;
}

export const QUAD_EXTERNAL_WGSL = quadShader("texture_external", "textureSampleBaseClampToEdge");

export const QUAD_TEXTURE_WGSL = quadShader("texture_2d<f32>", "textureSample");

export const SDF_RECT_WGSL = `${layerMath}
struct Rect {
  rowX: vec4f,
  rowY: vec4f,
  geometry: vec4f,
  padParams: vec4f,
  fill: vec4f,
  gradStart: vec4f,
  gradEnd: vec4f,
  gradient: vec4f,
  border: vec4f,
  effects: vec4f,
  shadow: vec4f,
}
@group(0) @binding(0) var<uniform> u: Rect;

@vertex fn vs(@builtin(vertex_index) i: u32) -> LayerVertex {
  let t = corner(i);
  let p = mix(-u.padParams.xy, u.geometry.xy + u.padParams.zw, t);
  return LayerVertex(ndc(p, u.rowX, u.rowY), p, t);
}

fn premul(color: vec4f) -> vec4f {
  return vec4f(color.rgb * color.a, color.a);
}

@fragment fn fs(v: LayerVertex) -> @location(0) vec4f {
  let d = boxDistance(v.local, u.geometry);
  let aa = max(0.5 * fwidth(d), 0.0001);
  let outer = coverage(d, aa);
  let inner = coverage(d + max(u.effects.x, 0.0), aa);
  let axis = u.gradient.yz;
  let span = max(dot(abs(axis), u.geometry.xy), 0.0001);
  let t = clamp(0.5 + dot(v.local - u.geometry.xy * 0.5, axis) / span, 0.0, 1.0);
  let base = select(u.fill, mix(u.gradStart, u.gradEnd, t), u.gradient.x > 0.0);
  let fill = premul(base);
  let edge = premul(u.border) + fill * (1.0 - u.border.a);
  let rect = fill * inner + edge * (outer - inner);
  let shadowDist = boxDistance(v.local - u.effects.yz, u.geometry);
  let sigma = max(0.0001, u.effects.w);
  let soft = 1.0 / (1.0 + exp(clamp(1.7 * shadowDist / sigma, -80.0, 80.0)));
  let shadowMask = select(coverage(shadowDist, aa), soft, u.effects.w > 0.0);
  let shadow = premul(u.shadow) * shadowMask;
  return (rect + shadow * (1.0 - rect.a)) * clamp(u.geometry.w, 0.0, 1.0);
}
`;

const fullscreen = `
struct ScreenVertex {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}
@vertex fn vs(@builtin(vertex_index) i: u32) -> ScreenVertex {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return ScreenVertex(vec4f(uv * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), uv);
}
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var image: texture_2d<f32>;

fn tap(uv: vec2f) -> vec4f {
  return textureSample(image, linearSampler, uv);
}
`;

export const POSTFX_WGSL = `${fullscreen}
struct PostFx {
  grade: vec4f,
  balance: vec4f,
  size: vec4f,
}
@group(0) @binding(0) var<uniform> u: PostFx;

fn toLinear(c: vec3f) -> vec3f {
  let high = pow((c + vec3f(0.055)) / 1.055, vec3f(2.4));
  return select(high, c / 12.92, c <= vec3f(0.04045));
}
fn toSrgb(c: vec3f) -> vec3f {
  let high = 1.055 * pow(c, vec3f(1.0 / 2.4)) - vec3f(0.055);
  return select(high, c * 12.92, c <= vec3f(0.0031308));
}

@fragment fn fs(v: ScreenVertex) -> @location(0) vec4f {
  let pixel = textureLoad(image, vec2i(v.position.xy), 0);
  let fade = clamp(u.balance.z, 0.0, 1.0);
  if (all(u.grade == vec4f(0.0, 1.0, 1.0, 0.0)) && all(u.balance.xy == vec2f(0.0))) {
    return vec4f(pixel.rgb * fade, pixel.a);
  }
  var rgb = toLinear(pixel.rgb / max(pixel.a, 0.000001)) * exp2(u.grade.x);
  rgb *= exp2(vec3f(u.balance.x, -u.balance.y, -u.balance.x));
  rgb = (rgb - vec3f(0.18)) * u.grade.y + vec3f(0.18);
  let luma = dot(rgb, vec3f(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3f(luma), rgb, u.grade.z);
  let p = v.uv * 2.0 - vec2f(1.0);
  rgb *= clamp(1.0 - u.grade.w * smoothstep(0.15, 2.0, dot(p,p)), 0.0, 1.0);
  rgb = toSrgb(clamp(rgb, vec3f(0.0), vec3f(1.0))) * fade;
  return vec4f(rgb * pixel.a, pixel.a);
}
`;

const blur = `${fullscreen}
struct Blur {
  params: vec4f,
  size: vec4f,
}
@group(0) @binding(0) var<uniform> u: Blur;

fn diagonals(uv: vec2f, d: vec2f) -> vec4f {
  let other = vec2f(d.x, -d.y);
  return tap(uv + d) + tap(uv - d) + tap(uv + other) + tap(uv - other);
}
`;

export const BLUR_DOWNSAMPLE_WGSL = `${blur}
@fragment fn fs(v: ScreenVertex) -> @location(0) vec4f {
  let d = u.params.xy * u.params.z;
  return (4.0 * tap(v.uv) + diagonals(v.uv, d)) / 8.0;
}
`;

export const BLUR_UPSAMPLE_WGSL = `${blur}
@fragment fn fs(v: ScreenVertex) -> @location(0) vec4f {
  let d = u.params.xy * u.params.z;
  let x = vec2f(2.0 * d.x, 0.0);
  let y = vec2f(0.0, 2.0 * d.y);
  let axial = tap(v.uv + x) + tap(v.uv - x) + tap(v.uv + y) + tap(v.uv - y);
  return (axial + 2.0 * diagonals(v.uv, d)) / 12.0;
}
`;

export const BLIT_WGSL = `${fullscreen}
@fragment fn fs(v: ScreenVertex) -> @location(0) vec4f {
  return tap(v.uv);
}
`;
