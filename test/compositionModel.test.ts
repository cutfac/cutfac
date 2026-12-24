import { expect, test } from "bun:test";

import { isSelfContainedModel } from "../src/core/compositionModel.ts";
import { buildMinimalTestGlb } from "../web/src/lib/gpu/gpu-scene3d-math.ts";

const encode = (json: string) => new TextEncoder().encode(json);

const model = (fields: string) => encode(`{"asset":{"version":"2.0"},${fields}}`);

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("a GLB must have exactly one JSON interpretation and a complete embedded buffer", () => {
  const glb = buildMinimalTestGlb();
  const surrounded = new Uint8Array(glb.length + 8);
  surrounded.set(glb, 4);
  expect(isSelfContainedModel(surrounded.subarray(4, -4))).toBe(true);
  expect(isSelfContainedModel(glb.subarray(0, -1))).toBe(false);
  const words = new DataView(glb.buffer, glb.byteOffset, glb.length);
  const end = 20 + words.getUint32(12, true);
  const secondJson = glb.subarray(12, end);
  const ambiguous = new Uint8Array(glb.length + secondJson.length);
  ambiguous.set(glb);
  ambiguous.set(secondJson, glb.length);
  new DataView(ambiguous.buffer).setUint32(8, ambiguous.length, true);
  expect(isSelfContainedModel(ambiguous)).toBe(false);
  words.setUint32(8, end, true);
  expect(isSelfContainedModel(glb.subarray(0, end))).toBe(false);
});

test("glTF only admits embedded resources, even in optional extension payloads", () => {
  const buffer = '"buffers":[{"byteLength":2,"uri":"data:application/octet-stream;base64,AQI="}]';
  expect(
    isSelfContainedModel(model(`${buffer},"images":[{"uri":"data:image/png;base64,${png}"}]`)),
  ).toBe(true);

  for (const fields of [
    '"buffers":[{"byteLength":2,"uri":"mesh.bin"}]',
    '"images":[{"uri":"blob:local"}]',
    '"images":[{"uri":"data:image/png,not-base64"}]',
    '"images":[{"uri":"data:image/png;base64,AAAA#remote"}]',
    '"extensions":{"EXT_audio":{"clips":[{"\\u0075ri":"a.ogg"}]}}',
    '"extras":{"nested":{"textureURL":"textures/a.png"}}',
    '"extensions":{"EXT_custom":{"path":"https://example.org/mesh"}}',
    '"extensions":{"EXT_custom":{"path":"textures/mesh.png"}}',
    '"extensions":{"EXT_metadata":{"license":{"uri":"https://example.org/license"}}}',
    '"extras":{"note":"https://example.org/readme","textureURL":"https://example.org/a.png"}',
    '"images":[{"uri":["data:image/png;base64,AAAA"]}]',
    `"images":[{"uri":"data:image/jpeg;base64,${png}"}]`,
    `"images":[{"uri":"data:image/png;base64,${png}"}],"textures":[{"source":1}]`,
    '"textures":[{"extensions":{"EXT_texture_webp":{"source":0}}}]',
  ]) {
    expect(isSelfContainedModel(model(fields))).toBe(false);
  }
});

function binaryImage(bytes: Buffer) {
  const json = Buffer.from(`{"asset":{"version":"2.0"},"buffers":[{"byteLength":${bytes.length}}],
    "bufferViews":[{"buffer":0,"byteOffset":4,"byteLength":${bytes.length - 4}}],
    "images":[{"bufferView":0,"mimeType":"image/png"}]}`);

  const length = Math.ceil(json.length / 4) * 4;
  const binary = Math.ceil(bytes.length / 4) * 4;
  const glb = Buffer.alloc(28 + length + binary, 0x20);
  glb.write("glTF");
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(length, 12);
  glb.write("JSON", 16);
  json.copy(glb, 20);
  glb.writeUInt32LE(binary, 20 + length);
  glb.write("BIN\0", 24 + length);
  bytes.copy(glb, 28 + length);

  return glb;
}

test("texture dimensions are checked for inline images and offset buffer views before decoding", () => {
  const huge = Buffer.from(png, "base64");
  huge.writeUInt32BE(20000, 16);
  huge.writeUInt32BE(20000, 20);

  for (const [payload, allowed] of [
    [png, true],
    [huge.toString("base64"), false],
    ["AAAA", false],
  ] as const) {
    const direct = model(`"images":[{"uri":"data:image/png;base64,${payload}"}]`);
    expect(isSelfContainedModel(direct)).toBe(allowed);
    const bytes = Buffer.concat([Buffer.alloc(4), Buffer.from(payload, "base64")]);
    expect(isSelfContainedModel(binaryImage(bytes))).toBe(allowed);

    const embedded =
      model(`"buffers":[{"byteLength":${bytes.length},"uri":"data:application/octet-stream;base64,${bytes.toString("base64")}"}],
      "bufferViews":[{"buffer":0,"byteOffset":4,"byteLength":${bytes.length - 4}}],
      "images":[{"bufferView":0,"mimeType":"image/png"}]`);

    expect(isSelfContainedModel(embedded)).toBe(allowed);
  }
});

test("individually allowed textures must also fit together", () => {
  const large = Buffer.from(png, "base64");
  large.writeUInt32BE(4096, 16);
  large.writeUInt32BE(4096, 20);
  const image = `{"uri":"data:image/png;base64,${large.toString("base64")}"}`;
  expect(isSelfContainedModel(model(`"images":[${image}]`))).toBe(true);
  expect(isSelfContainedModel(model(`"images":[${image},${image},${image}]`))).toBe(false);
});

test("tiny files cannot request unbounded zero-initialized geometry", () => {
  const bytes = model('"accessors":[{"count":100000000,"componentType":5126,"type":"VEC3"}]');
  expect(isSelfContainedModel(bytes)).toBe(false);
});

test("attribution links are metadata, not model dependencies", () => {
  const bytes = encode(`{
    "asset":{"version":"2.0","generator":"Blender","copyright":"https://example.org/artist"},
    "extras":{"note":"https://example.org/readme"},
    "extensions":{"EXT_metadata":{"license":"https://example.org/license"}}
  }`);

  expect(isSelfContainedModel(bytes)).toBe(true);
});
