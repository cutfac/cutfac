function pixels(width: number, height: number) {
  return width <= 8192 && height <= 8192 ? width * height : 0;
}

function png(view: DataView) {
  if (
    view.byteLength < 33 ||
    view.getUint32(0) !== 0x89504e47 ||
    view.getUint32(4) !== 0x0d0a1a0a ||
    view.getUint32(8) !== 13 ||
    view.getUint32(12) !== 0x49484452
  )
    return 0;
  let offset = 33;

  for (let i = 0; i < 512 && offset + 12 <= view.byteLength; i++) {
    const type = view.getUint32(offset + 4);
    offset += 12 + view.getUint32(offset);

    if (offset > view.byteLength || type === 0x6163544c) return 0; // acTL

    if (type === 0x49444154) return pixels(view.getUint32(16), view.getUint32(20)); // IDAT
  }

  return 0;
}

function jpeg(view: DataView) {
  if (view.byteLength < 2 || view.getUint16(0) !== 0xffd8) return 0;
  let offset = 2;

  for (let i = 0; i < 1024 && offset + 4 <= view.byteLength; i++) {
    if (view.getUint8(offset) !== 0xff) return 0;
    const marker = view.getUint8(offset + 1);

    if (marker === 0xff) {
      offset++;
      continue;
    }

    const size = view.getUint16(offset + 2);

    if (size < 2 || offset + 2 + size > view.byteLength) return 0;

    if (marker >= 0xc0 && marker <= 0xc2 && size >= 8)
      return pixels(view.getUint16(offset + 7), view.getUint16(offset + 5));

    if (marker === 0xda || marker === 0xd9) return 0;
    offset += size + 2;
  }

  return 0;
}

function webp(view: DataView) {
  if (
    view.byteLength < 20 ||
    view.getUint32(0) !== 0x52494646 ||
    view.getUint32(4, true) + 8 !== view.byteLength ||
    view.getUint32(8) !== 0x57454250
  )
    return 0;
  let offset = 12;
  let canvas = 0;

  for (let i = 0; i < 64 && offset + 8 <= view.byteLength; i++) {
    const type = view.getUint32(offset);
    const size = view.getUint32(offset + 4, true);
    offset += 8;

    if (offset + size > view.byteLength) return 0;

    if (type === 0x56503858) {
      // VP8X
      if (i !== 0 || size !== 10 || (view.getUint8(offset) & 2) !== 0) return 0;
      const side = (end: number) => 1 + (view.getUint32(end - 4, true) >>> 8);
      canvas = pixels(side(offset + 7), side(offset + 10));

      if (canvas === 0) return 0;
    } else if (type === 0x5650384c) {
      // VP8L
      if (size < 5 || view.getUint8(offset) !== 0x2f) return 0;
      const bits = view.getUint32(offset + 1, true);
      const area = pixels((bits & 16383) + 1, ((bits >>> 14) & 16383) + 1);

      return canvas !== 0 && canvas !== area ? 0 : area;
    } else if (type === 0x56503820) {
      // VP8
      if (size < 10 || (view.getUint32(offset + 2) & 0xffffff) !== 0x9d012a) return 0;

      const area = pixels(
        view.getUint16(offset + 6, true) & 16383,
        view.getUint16(offset + 8, true) & 16383,
      );

      return canvas !== 0 && canvas !== area ? 0 : area;
    } else if (canvas === 0 || type === 0x414e494d || type === 0x414e4d46) return 0;
    offset += size + (size & 1);
  }

  return 0;
}

export function modelTexturePixels(bytes: Uint8Array, mime: string): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  switch (mime.toLowerCase()) {
    case "image/png":
      return png(view);
    case "image/jpeg":
      return jpeg(view);
    case "image/webp":
      return webp(view);
    default:
      return 0;
  }
}
