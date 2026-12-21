import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { createElement } from "react";

import { heldDraft, holdDraft } from "../web/src/lib/newVideo.ts";
import {
  file,
  mime,
  mount,
  pointer,
  restorePointerDragHost,
  setupPointerDragHost,
  transfer,
  video,
} from "./itemPointerDragSupport.ts";
import { renderEnglish } from "./renderEnglish.ts";

beforeAll(setupPointerDragHost);

afterAll(restorePointerDragHost);

test("both gallery links are draggable and the thumbnail carries only the video identity", async () => {
  const { Tile } = await import("../web/src/views/GalleryTile.tsx");
  const rename = await import("../web/src/components/rename-field.tsx");
  using renaming = spyOn(rename, "useRenaming");
  renaming.mockReturnValue(false);

  const markup = renderEnglish(
    createElement(Tile, {
      item: video,
      work: { kind: "quiet" },
      selected: false,
      formatTitle: (id) => id,
      onMenu() {},
      onToggle() {},
      menu: null,
    }),
  );

  expect(markup.match(/<a [^>]*draggable="true"/g) ?? []).toHaveLength(2);
  await using board = await mount();
  await board.workspace();
  const drag = transfer();
  await board.host.fire("dragstart", board.host.children[0]!, drag);
  expect(drag.types).toEqual([mime]);
  expect(drag.effectAllowed).toBe("copy");
  expect(JSON.parse(drag.getData(mime))).toEqual({
    version: 1,
    session: expect.any(String),
    pointer,
  });
});

test("mixed files + pointer drops once at the innermost target and never as a file", async () => {
  await using board = await mount();
  await board.plain();
  const drag = transfer();
  drag.items.push(file);
  const { host, files, drops, outer } = board;
  await host.fire("drop", host.children[0]!, drag);
  expect(files.splice(0)).toEqual(["sample.txt"]);
  drag.setData(mime, "foreign");
  await host.fire("drop", host.children[0]!, drag);
  expect(files).toEqual([]);
  await board.workspace();
  const page = host.children[1]!;
  await host.fire("dragstart", host.children[0]!, drag);
  await host.fire("drop", page.children[0]!.children[0]!, drag);
  expect(drops).toEqual([pointer]);
  expect(outer).toEqual([]);
  expect(files).toEqual([]);
  await host.fire("drop", page, drag);
  expect(outer).toEqual([pointer]);
});

test("malformed, other-version and other-workspace transfers cannot navigate, attach or upload", async () => {
  await using board = await mount();
  await board.plain();
  const { host, files, drops, outer } = board;
  const drag = transfer();
  drag.items.push(file);
  drag.setData(mime, "{");
  expect((await host.fire("drop", host.children[0]!, drag)).defaultPrevented).toBe(true);
  expect(files).toEqual([]);
  await board.workspace();
  await host.fire("dragstart", host.children[0]!, drag);
  const data = drag.getData(mime);
  holdDraft({ pointers: [pointer] });
  await board.workspace("second");
  expect(heldDraft()).toEqual({});
  const target = host.children[1]!.children[0]!;
  const current = transfer();
  await host.fire("dragstart", host.children[0]!, current);

  for (const invalid of [data, "{", current.getData(mime).replace('"version":1', '"version":2')]) {
    drag.setData(mime, invalid);
    expect((await host.fire("drop", target, drag)).defaultPrevented).toBe(true);
  }

  expect(drops).toEqual([]);
  expect(outer).toEqual([]);
  expect(files).toEqual([]);
});
