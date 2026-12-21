import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";

import type { ItemDetail } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { ko } from "../web/src/i18n/ko.tsx";
import { heldDraft, holdDraft } from "../web/src/lib/newVideo.ts";
import {
  api,
  applyPointerRequestEnv,
  fixedPointers,
  hashChange,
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
  teaser,
} from "./pointerRequestSupport.ts";

beforeAll(applyPointerRequestEnv);

afterEach(resetPointerRequests);

afterAll(restorePointerRequestEnv);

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

  expect([create.mock.calls.length, upload.mock.calls]).toEqual([1, [["new-video", footage]]]);
  expect(post.mock.calls[0]?.[1].creative).toBeUndefined();
  expect(post.mock.calls[0]?.[1]).toMatchObject({
    body: text,
    media: "clip.mp4",
    variants: 2,
    pointers: [recap],
  });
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
