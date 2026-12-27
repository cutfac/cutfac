import { expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MediaThumbnail } from "../web/src/components/editor/media-thumbnail.tsx";
import { doc } from "./previewMediaSupport.ts";

test("composition thumbnails use the stage source unless the asset has no stamp", async () => {
  const { location, window } = globalThis;
  Object.assign(globalThis, {
    window: window ?? {},
    location: { search: "?api=http://cutfac.test" },
  });

  try {
    await import("./renderEnglish.ts");

    const { compositionMediaUrl } = await import("../web/src/components/editor/item-media.tsx");

    const { episode } = await import("./editorTabsSupport.ts");
    const item = episode("demo");
    const media = { name: "clip.webm", kind: "video", mtime: 10, size: 20 } as const;
    const live = { ...doc, dir: item.dir, assets: { ...doc.assets, "logo.png": "b" } };
    expect(compositionMediaUrl(item, media, live)).toBe(
      "http://cutfac.test/files/items/demo/clip.webm?v=a",
    );
    expect(compositionMediaUrl(item, { ...media, kind: "image", name: "logo.png" }, live)).toBe(
      "http://cutfac.test/files/items/demo/logo.png?v=b",
    );
    const fallback = "http://cutfac.test/files/items/demo/clip.webm?v=10&size=20";

    for (const stamp of ["", "missing"]) {
      expect(compositionMediaUrl(item, media, { ...live, assets: { [media.name]: stamp } })).toBe(
        fallback,
      );
    }

    expect(compositionMediaUrl(item, media)).toBe(fallback);
  } finally {
    Object.assign(globalThis, { location, window });
  }
});

const render = (
  kind: "video" | "image",
  poster?: string,
  src = "/files/items/demo/Source.mp4?v=1&size=2",
) =>
  renderToStaticMarkup(
    createElement(MediaThumbnail, {
      src,
      media: { kind },
      waiting: true,
      poster,
    }),
  );

test("video thumbnails request anonymous CORS only for non-relative sources", () => {
  expect(render("video", undefined, "https://media.test/a.mp4")).toMatch(
    /crossorigin="anonymous"/i,
  );
  expect(render("video")).not.toMatch(/crossorigin/i);
});

test("media strip thumbnails are decoration beside the file name, out of the accessibility tree", () => {
  for (const markup of [render("video"), render("image"), render("video", "/files/poster.jpg")]) {
    expect(markup).toMatch(/<(video|img)\b[^>]*aria-hidden="true"/);
  }
});
