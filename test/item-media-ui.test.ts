import { expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MediaThumbnail } from "../web/src/components/editor/media-thumbnail.tsx";

const render = (kind: "video" | "image", poster?: string) =>
  renderToStaticMarkup(
    createElement(MediaThumbnail, {
      src: "/files/items/demo/Source.mp4?v=1&size=2",
      media: { kind },
      waiting: true,
      poster,
    }),
  );

test("media strip thumbnails are decoration beside the file name, out of the accessibility tree", () => {
  for (const markup of [render("video"), render("image"), render("video", "/files/poster.jpg")]) {
    expect(markup).toMatch(/<(video|img)\b[^>]*aria-hidden="true"/);
  }
});
