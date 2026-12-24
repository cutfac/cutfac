import { Option, Schema } from "effect";

import { modelTexturePixels } from "./compositionModelTexture.ts";

export const MAX_MODEL_BYTES = 128 * 1024 * 1024;

export const MAX_LIVE_MODEL_BYTES = 512 * 1024 * 1024;

const json = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));

const utf8 = Option.liftThrowable((bytes: Uint8Array) =>
  new TextDecoder("utf-8", { fatal: true }).decode(bytes),
);

const positive = Schema.Int.check(Schema.isGreaterThan(0));

const index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const uri = Schema.optionalKey(Schema.String);

const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

const Model = Schema.Struct({
  asset: Schema.Struct({ version: Schema.Literal("2.0") }),
  accessors: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        count: positive,
        type: Schema.Literals(["SCALAR", "VEC2", "VEC3", "VEC4", "MAT2", "MAT3", "MAT4"]),
      }),
    ),
  ),
  buffers: Schema.optionalKey(Schema.Array(Schema.Struct({ byteLength: positive, uri }))),
  bufferViews: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        buffer: index,
        byteOffset: Schema.optionalKey(index),
        byteLength: positive,
        extensions: Schema.optionalKey(Schema.Unknown),
      }),
    ),
  ),
  images: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        uri,
        bufferView: Schema.optionalKey(index),
        mimeType: Schema.optionalKey(Schema.String),
      }),
    ).check(Schema.isMaxLength(256)),
  ),
  textures: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        source: Schema.optionalKey(index),
        extensions: Schema.optionalKey(
          Schema.Record(Schema.String, Schema.Struct({ source: index })),
        ),
      }),
    ).check(Schema.isMaxLength(256)),
  ),
});

const isModel = Schema.is(Model);

const imageType = /^image\/(?:png|jpeg|webp)$/iu;

const bufferType = /^application\/(?:octet-stream|gltf-buffer)$/iu;

function embeddedLength(value: string, type: RegExp): number {
  const comma = value.indexOf(",");

  if (comma < 0 || comma > 64 || !value.startsWith("data:")) return -1;
  const header = value.slice(5, comma);

  if (!header.endsWith(";base64") || !type.test(header.slice(0, -7))) return -1;
  const payload = value.slice(comma + 1);

  if (payload.length % 4 !== 0 || !/^[a-zA-Z0-9+/]+={0,2}$/u.test(payload)) return -1;
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;

  return (payload.length / 4) * 3 - padding;
}

const text = Schema.is(Schema.String);

const container = Schema.is(Schema.ObjectKeyword);

const external =
  /^\s*(?:[a-z][a-z0-9+.-]*:\/\/|(?:https?|data|file|blob|javascript):|[/\\]{2}|\.\.[/\\])/iu;

const attribution = /^(?:copyright|generator|author|license|attribution|description|notes?)$/iu;

// Only buffers and images may carry URIs. Inspect the unstripped JSON, including extras.
function safeFields(model: typeof Model.Type): boolean {
  const resources = new Set<object>([...(model.buffers ?? []), ...(model.images ?? [])]);
  const stack: { node: object; depth: number }[] = [{ node: model, depth: 0 }];

  while (stack.length > 0) {
    const item = stack.pop();

    if (item === undefined || item.depth > 64) return false;

    for (const [key, child] of Object.entries(item.node)) {
      if (key === "uri" && resources.has(item.node)) continue;

      if (attribution.test(key) && text(child) && /^\s*https?:\/\//iu.test(child)) continue;

      if (/^(?:__proto__|prototype|constructor)$|(?:uri|url|href|src)s?$/iu.test(key.trim()))
        return false;

      if (
        text(child) &&
        (external.test(child) || /^(?:file|source|filename|resource)$/iu.test(key))
      )
        return false;

      if (
        /path$/iu.test(key) &&
        text(child) &&
        !/^(?:translation|rotation|scale|weights|pointer)$/u.test(child)
      )
        return false;

      if (container(child)) stack.push({ node: child, depth: item.depth + 1 });
    }
  }

  return true;
}

const base64 = Schema.decodeOption(Schema.Uint8ArrayFromBase64);

const decodeData = (value: string) => Option.getOrNull(base64(value.slice(value.indexOf(",") + 1)));

function textureBytes(model: typeof Model.Type, binary: Uint8Array): number {
  const decoded = new Map<number, Uint8Array>();
  const areas: number[] = [];
  let pixels = 0;

  for (const image of model.images ?? []) {
    let area = 0;

    if (image.uri !== undefined) {
      if (image.bufferView !== undefined || embeddedLength(image.uri, imageType) <= 0) return -1;
      const mime = image.uri.slice(5, image.uri.indexOf(";")).toLowerCase();

      if (image.mimeType !== undefined && image.mimeType.toLowerCase() !== mime) return -1;
      const bytes = decodeData(image.uri);

      if (bytes === null) return -1;
      area = modelTexturePixels(bytes, mime);
    } else {
      if (image.bufferView === undefined || image.mimeType === undefined) return -1;
      const view = model.bufferViews?.[image.bufferView];

      if (view === undefined || view.extensions !== undefined) return -1;
      const source = model.buffers?.[view.buffer]?.uri;

      const bytes =
        decoded.get(view.buffer) ?? (source === undefined ? binary : decodeData(source));

      if (bytes === null) return -1;
      decoded.set(view.buffer, bytes);
      const offset = view.byteOffset ?? 0;
      area = modelTexturePixels(bytes.subarray(offset, offset + view.byteLength), image.mimeType);
    }

    if (area === 0) return -1;
    areas.push(area);
    pixels += area;

    if (pixels > 32 * 1024 * 1024) return -1;
  }

  // Distinct samplers may allocate separate mip chains for the same image.
  const seen = new Set<number>();

  for (const texture of model.textures ?? []) {
    const sources = Object.values(texture.extensions ?? {}).map((ext) => ext.source);

    if (texture.source !== undefined) sources.push(texture.source);

    if (sources.length === 0) return -1;

    for (const source of sources) {
      const area = areas[source];

      if (area === undefined) return -1;

      if (seen.has(source)) pixels += area;
      seen.add(source);
    }
  }

  // RGBA bitmap plus a mipmapped GPU copy, with room for alignment.
  return pixels * 12;
}

function estimate(bytes: Uint8Array, binary: Uint8Array, fileSize: number): number {
  const parsed = Option.flatMap(utf8(bytes), json);

  if (Option.isNone(parsed) || !isModel(parsed.value)) return 0;
  const { buffers = [], bufferViews = [], accessors = [] } = parsed.value;

  if (!safeFields(parsed.value)) return 0;

  // Sparse and zero-filled accessors can allocate far more than the encoded file.
  const floats = accessors.reduce((sum, a) => sum + components[a.type] * a.count, 0);

  if (floats * 4 > MAX_MODEL_BYTES * 2) return 0;

  const binaryLength = binary.byteLength;

  if (binaryLength > 0 && (buffers[0] === undefined || buffers[0].uri !== undefined)) return 0;

  if (
    !buffers.every((buffer, i) =>
      buffer.uri === undefined
        ? i === 0 && binaryLength >= buffer.byteLength && binaryLength - buffer.byteLength < 4
        : embeddedLength(buffer.uri, bufferType) === buffer.byteLength,
    )
  )
    return 0;
  let cost = fileSize + floats * 4;

  for (const view of bufferViews) {
    if ((view.byteOffset ?? 0) + view.byteLength > (buffers[view.buffer]?.byteLength ?? 0))
      return 0;
    cost += view.byteLength;
  }

  if (cost > MAX_LIVE_MODEL_BYTES) return 0;
  const textures = textureBytes(parsed.value, binary);

  return textures < 0 || cost + textures > MAX_LIVE_MODEL_BYTES ? 0 : cost + textures;
}

function footprint(bytes: Uint8Array): number {
  if (bytes.byteLength < 4 || bytes.byteLength > MAX_MODEL_BYTES) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (offset: number) => view.getUint32(offset, true);

  if (word(0) !== 0x46546c67) return estimate(bytes, bytes.subarray(0, 0), bytes.length);

  if (
    view.byteLength < 20 ||
    word(4) !== 2 ||
    word(8) !== view.byteLength ||
    word(16) !== 0x4e4f534a
  )
    return 0;
  const end = 20 + word(12);

  if (end % 4 !== 0 || end > view.byteLength) return 0;
  const content = bytes.subarray(20, end);

  if (end === view.byteLength) return estimate(content, bytes.subarray(0, 0), bytes.length);

  if (end + 8 >= view.byteLength || word(end + 4) !== 0x004e4942) return 0;
  const length = word(end);

  if (length % 4 !== 0 || end + 8 + length !== view.byteLength) return 0;

  return estimate(content, bytes.subarray(end + 8), bytes.length);
}

export function modelMemoryBytes(bytes: Uint8Array): Option.Option<number> {
  const cost = footprint(bytes);

  return cost > 0 ? Option.some(cost) : Option.none();
}

export function isSelfContainedModel(bytes: Uint8Array): boolean {
  return Option.isSome(modelMemoryBytes(bytes));
}
