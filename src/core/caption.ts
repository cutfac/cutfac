import type { Resvg as ResvgClass } from "@resvg/resvg-wasm";
import { Effect, Option, Ref, Semaphore } from "effect";

import { type Caption, captionKey, textHeight } from "./composition.ts";
import { CommandFailed } from "./errors.ts";
import { Workspace } from "./workspace.ts";

interface Typeface {
  Resvg: typeof ResvgClass;
  data: Uint8Array;
  digest: string;
}

const face = Ref.makeUnsafe(Option.none<Typeface>());

const once = Semaphore.makeUnsafe(1);

const failure = (cause: unknown) =>
  new CommandFailed({ message: `Could not draw the caption: ${String(cause)}` });

// initWasm may only run once per process, including when several workspaces are open.
const font = once.withPermits(1)(
  Effect.gen(function* () {
    const loaded = yield* Ref.get(face);

    if (Option.isSome(loaded)) return loaded.value;
    const ws = yield* Workspace;

    const [{ initWasm, Resvg }, { default: wasm }, { default: fontPath }] =
      yield* Effect.tryPromise({
        try: () =>
          Promise.all([
            import("@resvg/resvg-wasm"),
            import("@resvg/resvg-wasm/index_bg.wasm", { with: { type: "file" } }),
            import("../../samples/fonts/Pretendard-Bold.otf", { with: { type: "file" } }),
          ]),
        catch: failure,
      });

    const bytes = yield* ws.peekBytes(wasm, 8 * 1024 * 1024);
    const data = yield* ws.peekBytes(fontPath, 4 * 1024 * 1024);
    const digest = new Bun.CryptoHasher("sha256").update(bytes).update(data).digest("hex");
    const resource = { data, digest, Resvg };
    yield* Effect.tryPromise({ try: () => initWasm(Uint8Array.from(bytes)), catch: failure }).pipe(
      Effect.andThen(Ref.set(face, Option.some(resource))),
      Effect.uninterruptible,
    );

    return resource;
  }),
);

const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function draw(caption: Caption, width: number, bytes: Uint8Array, Resvg: typeof ResvgClass) {
  const { size, color, text } = caption;
  const lines = text.split("\n");
  const height = textHeight(caption);

  const spans = lines.map((line, i) => {
    const y = height / 2 + size * (0.36 + 1.25 * (i - (lines.length - 1) / 2));

    return `<text x="${width / 2}" y="${y}" xml:space="preserve">${escape(line)}</text>`;
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g fill="${color}" text-anchor="middle" font-family="Pretendard" font-weight="700" font-size="${size}">${spans.join("")}</g></svg>`;
  const tree = new Resvg(svg, { font: { fontBuffers: [bytes], defaultFontFamily: "Pretendard" } });

  try {
    const image = tree.render();

    try {
      return image.asPng();
    } finally {
      image.free();
    }
  } finally {
    tree.free();
  }
}

const captions = new Map<string, Uint8Array>();

const rasterBytes = Ref.makeUnsafe(0);

const limit = 16 * 1024 * 1024;

export const captionPixels = Effect.fn("composition.captionPixels")(function* (
  caption: Caption,
  width: number,
) {
  const { data, Resvg } = yield* font;

  const key = captionKey(caption, width);
  const saved = captions.get(key);

  if (saved !== undefined) {
    captions.delete(key);
    captions.set(key, saved);

    return saved;
  }

  const bytes = yield* Effect.try({ try: () => draw(caption, width, data, Resvg), catch: failure });

  if (bytes.byteLength <= limit)
    yield* Ref.update(rasterBytes, (used) => {
      let next = used + bytes.byteLength;

      for (const [prior, bitmap] of captions) {
        if (next <= limit && captions.size < 512) break;
        captions.delete(prior);
        next -= bitmap.byteLength;
      }

      captions.set(key, bytes);

      return next;
    });

  return bytes;
});

export const fontDigest = Effect.map(font, (loaded) => loaded.digest);
