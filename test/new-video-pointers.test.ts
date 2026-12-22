import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act, createElement } from "react";

import { itemNotFoundMessage } from "../src/core/errors.ts";
import type { ItemDetail, ItemPointer } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { ko } from "../web/src/i18n/ko.tsx";
import { clearHeldPointers, heldDraft, holdDraft } from "../web/src/lib/newVideo.ts";
import { live } from "./canvasWindowFilmRow.ts";
import { episode } from "./editorTabsSupport.ts";
import {
  api,
  applyPointerRequestEnv,
  captured,
  fixedPointers,
  frameUploads,
  frameUrl,
  hashChange,
  holdFrame,
  i18n,
  made,
  NewVideo,
  openNewVideo,
  opened,
  outro,
  receipt,
  recap,
  resetPointerRequests,
  restorePointerRequestEnv,
  Routed,
  settle,
  show,
  staged,
  takeHandedPointers,
  teaser,
  teaserPart,
} from "./pointerRequestSupport.ts";

beforeAll(applyPointerRequestEnv);

afterEach(resetPointerRequests);

afterAll(restorePointerRequestEnv);

for (const prior of ["missing", "loaded"]) {
  test(`reusing a ${prior} video ID sends footage, references and the first prompt as the new owner`, async () => {
    const { startVideo } = await import("../web/src/views/new-video-start.ts");
    const { itemStore } = await import("../web/src/lib/item-store.ts");
    const { filmStore } = await import("../web/src/lib/film-store.ts");
    const id = `intro-${prior}`;
    const old = episode(id, "t1");
    const store = itemStore(id, old);
    const films = filmStore(id, live);
    using reads = spyOn(api, "item").mockRejectedValue(new Error(itemNotFoundMessage(id)));

    if (prior === "missing") await store.refresh();
    const late = Promise.withResolvers<ItemDetail>();
    reads.mockReturnValueOnce(late.promise);
    const reading = store.refresh();
    const ticket = store.ticket();
    const current = episode(id, "t2");
    const footage = new File(["clip"], "raw.mp4");
    const file = new File(["notes"], "notes.txt");
    const clip = { kind: "video", name: footage.name, size: footage.size, mtime: 1 } as const;
    const filmed = { ...current, media: [clip] };
    using create = spyOn(api, "createItem");
    create.mockResolvedValue(current);
    using upload = spyOn(api, "uploadMedia").mockResolvedValue(filmed);

    using references = spyOn(api, "uploadReferences").mockResolvedValue({
      item: filmed,
      added: ["references/notes.txt"],
    });

    using post = spyOn(api, "requestEdit").mockResolvedValue({ ...receipt, item: filmed });
    await startVideo({
      plan: { message: "Trim the intro", creative: undefined, planning: false },
      title: Option.some("Intro"),
      fallback: "Untitled",
      agent: "claude",
      settings: {},
      versions: 1,
      footage,
      uploads: [{ file, path: file.name }],
      pointers: [],
    });

    if (prior === "missing") late.reject(new Error(itemNotFoundMessage(id)));
    else late.resolve(old);
    await reading;
    expect(upload.mock.calls).toEqual([[id, footage, { owner: "t2" }]]);
    expect(references.mock.calls).toEqual([[id, [{ file, path: file.name }], { owner: "t2" }]]);
    expect(post.mock.calls[0]?.[1]).toMatchObject({
      body: "Trim the intro",
      ifMatch: { owner: "t2" },
      media: footage.name,
      attachments: ["references/notes.txt"],
    });
    expect(store.current(ticket)).toBe(false);
    expect(store.data?.doc.created).toBe("t2");
    expect(films.data?.revision).toBeUndefined();
    expect(opened).toEqual([`#/item/${id}`]);
  });
}

for (const [locale, messages] of [
  ["en", en],
  ["ko", ko],
] as const) {
  test(`New video makes nothing when a video is attached, then sends it as a request for ideas (${locale})`, async () => {
    using words = spyOn(i18n, "useMessages");
    using network = spyOn(globalThis, "fetch");
    using create = spyOn(api, "createItem").mockResolvedValue(made);
    using post = spyOn(api, "requestEdit").mockResolvedValue({ ...receipt, item: made });

    words.mockReturnValue(messages);
    opened.length = 0;
    await using page = await show(createElement(NewVideo, { defaultAgent: "claude" }));

    await act(() => page.box().pointerInput?.onAdd(teaser("2026-11-01")));
    expect(page.box().pointerInput?.pointers).toEqual([teaser("2026-11-01")]);
    expect(page.box().ready).toBe(true);
    expect([create, post, network].map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0]);

    await act(() => page.box().onSend("steer"));
    await settle();

    expect(create.mock.calls).toEqual([[{ title: messages.story.title }]]);
    expect(network).not.toHaveBeenCalled();
    expect(post.mock.calls.map(([id, input]) => [id, input])).toMatchObject([
      [
        "new-video",
        {
          body: messages.creative.fromFiles,
          creative: { kind: "ideas" },
          pointers: [teaser("2026-11-01")],
          requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
        },
      ],
    ]);
    expect(opened).toEqual(["#/item/new-video"]);
  });
}

test("a video attached to a New video made straight from footage keeps it direct, with the footage and versions", async () => {
  using words = spyOn(i18n, "useMessages");
  const clip = { kind: "video", name: "clip.mp4", size: 6, mtime: 1 } as const;
  const filmed = { ...made, media: [clip] };
  const footage = new File(["frames"], "clip.mp4", { type: "video/mp4" });
  const text = "Cut this to fifteen seconds";
  using create = spyOn(api, "createItem").mockResolvedValue(made);
  using upload = spyOn(api, "uploadMedia").mockResolvedValue(filmed);
  using post = spyOn(api, "requestEdit").mockResolvedValue({ ...receipt, item: filmed });

  words.mockReturnValue(en);
  await using page = await show(createElement(NewVideo, { defaultAgent: "claude" }));

  await page.drop([{ file: footage, path: "clip.mp4" }]);
  await act(() => {
    page.box().onBody(text);
    page.box().onVersions(2);
    page.box().pointerInput?.onAdd(recap);
  });
  expect([page.box().planning, page.box().pointerInput?.pointers]).toEqual([false, [recap]]);

  await act(() => page.box().onSend("steer"));
  await settle();

  expect([create.mock.calls.length, upload.mock.calls]).toEqual([
    1,
    [["new-video", footage, { owner: made.doc.created ?? "" }]],
  ]);
  expect(post.mock.calls[0]?.[1].creative).toBeUndefined();
  expect(post.mock.calls[0]?.[1]).toMatchObject({
    body: text,
    media: "clip.mp4",
    variants: 2,
    pointers: [recap],
  });
});

test("New video holds a video and two parts of it side by side and takes off only the one asked", async () => {
  using words = spyOn(i18n, "useMessages");
  const range = teaserPart("range");
  const frame = teaserPart("frame", { timecode: 4 });

  words.mockReturnValue(en);
  await using page = await show(createElement(NewVideo, { defaultAgent: "claude" }));

  for (const pointer of [teaser("2026-11-01"), range, frame, range])
    await act(() => page.box().pointerInput?.onAdd(pointer));

  expect(page.box().pointerInput?.pointers).toEqual([teaser("2026-11-01"), range, frame]);
  await act(() => page.box().pointerInput?.onRemove("range"));
  expect(page.box().pointerInput?.pointers).toEqual([teaser("2026-11-01"), frame]);
});

for (const outcome of ["opened", "asked for again before it opened", "not made"] as const) {
  test(`videos attached while a new video is being made wait for the next one: ${outcome}`, async () => {
    using words = spyOn(i18n, "useMessages");
    const making = Promise.withResolvers<ItemDetail>();
    using create = spyOn(api, "createItem").mockImplementation(() => making.promise);
    using post = spyOn(api, "requestEdit").mockResolvedValue({ ...receipt, item: made });

    words.mockReturnValue(en);
    await using page = await show(createElement(Routed));

    await act(() => page.box().pointerInput?.onAdd(teaser()));
    expect(page.box().pointerInput?.pointers).toEqual([teaser()]);
    await act(() => page.box().onSend("steer"));
    await act(() => holdDraft({ pointers: [outro] }));

    expect([page.box().pointerInput, fixedPointers(page.box().chips)]).toEqual([
      undefined,
      [{ pointers: [teaser()] }],
    ]);
    expect(heldDraft().pointers).toEqual([outro]);

    await act(async () =>
      outcome === "not made" ? making.reject(new Error("Offline")) : making.resolve(made),
    );
    await settle();
    expect(create).toHaveBeenCalledTimes(1);

    if (outcome === "not made") {
      expect(post).not.toHaveBeenCalled();
      expect([page.box().pointerInput?.pointers, heldDraft()]).toEqual([[teaser(), outro], {}]);

      return;
    }

    expect([opened, post.mock.calls.map(([, input]) => input.pointers)]).toEqual([
      ["#/item/new-video"],
      [[teaser()]],
    ]);

    if (outcome === "opened") {
      await hashChange();
      expect(heldDraft().pointers).toEqual([outro]);

      return;
    }

    openNewVideo({ pointers: [recap] });
    await hashChange();
    await hashChange();

    const fresh = page.box();

    expect([fresh.sending, fresh.body, fresh.pointerInput?.pointers, heldDraft()]).toEqual([
      false,
      "",
      [outro, recap],
      {},
    ]);
    expect(post).toHaveBeenCalledTimes(1);
  });
}

test("when a made video's first request fails, its parts wait in that video's composer, frames kept", async () => {
  using words = spyOn(i18n, "useMessages");
  using create = spyOn(api, "createItem").mockResolvedValue(made);
  using post = spyOn(api, "requestEdit").mockRejectedValue(new Error("Offline"));
  using upload = spyOn(frameUploads, "uploadPointerFrame").mockResolvedValue(staged);
  const part = teaserPart("first-take");
  const handed: ItemPointer[] = [];

  words.mockReturnValue(en);
  holdFrame("first-take", captured());
  const page = await show(createElement(NewVideo, { defaultAgent: "claude" }));

  await act(() => page.box().pointerInput?.onAdd(part));
  await act(() => page.box().onSend("steer"));
  await settle();
  // The video opening in its place takes the page away.
  await page[Symbol.asyncDispose]();
  await settle();
  takeHandedPointers(made.id, (incoming) => handed.push(...incoming))();

  expect([create.mock.calls.length, post.mock.calls.length, upload.mock.calls.length]).toEqual([
    1, 1, 1,
  ]);
  expect([opened, handed]).toEqual([["#/item/new-video"], [part]]);
  expect(Option.isSome(frameUrl("first-take"))).toBe(true);
});

test("a part past the limit, and the parts of a New video left unsent, let go of their frames", async () => {
  using words = spyOn(i18n, "useMessages");
  const keys = ["one", "two", "three", "four", "five", "six"];
  const held = () => keys.map((key) => Option.isSome(frameUrl(key)));

  words.mockReturnValue(en);

  for (const key of keys) holdFrame(key, captured());

  const page = await show(createElement(NewVideo, { defaultAgent: "claude" }));

  for (const key of keys) await act(() => page.box().pointerInput?.onAdd(teaserPart(key)));
  await settle();
  expect(held()).toEqual([true, true, true, true, true, false]);

  await page[Symbol.asyncDispose]();
  await settle();
  expect(held()).toEqual(keys.map(() => false));
});

test("a New video left while its video is being made lets go of its parts' frames once making it fails", async () => {
  using words = spyOn(i18n, "useMessages");
  const making = Promise.withResolvers<ItemDetail>();
  using create = spyOn(api, "createItem").mockImplementation(() => making.promise);

  words.mockReturnValue(en);
  holdFrame("left", captured());

  const page = await show(createElement(NewVideo, { defaultAgent: "claude" }));

  await act(() => page.box().pointerInput?.onAdd(teaserPart("left")));
  await act(() => void page.box().onSend("steer"));
  await page[Symbol.asyncDispose]();
  await settle();
  expect(Option.isSome(frameUrl("left"))).toBe(true);

  making.reject(new Error("Offline"));
  await settle();
  expect([create.mock.calls.length, Option.isSome(frameUrl("left"))]).toEqual([1, false]);
});

test("parts handed to a New video past what it takes, replaced by a link or cleared, let go of their frames", async () => {
  const keys = ["one", "two", "three", "four", "five", "six", "seven"];
  const held = () => keys.map((key) => Option.isSome(frameUrl(key)));

  for (const key of keys) holdFrame(key, captured());

  await settle();
  holdDraft({ pointers: [...keys.slice(0, 6), "one"].map((key) => teaserPart(key)) });
  expect(held()).toEqual([true, true, true, true, true, false, true]);

  holdDraft("A link of its own");
  expect(held()).toEqual([false, false, false, false, false, false, true]);

  holdDraft({ pointers: [teaserPart("seven")] });
  clearHeldPointers();
  expect([held(), heldDraft()]).toEqual([keys.map(() => false), { body: "A link of its own" }]);
});
