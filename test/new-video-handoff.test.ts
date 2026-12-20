import { afterEach, expect, test } from "bun:test";

import type { ItemPointer } from "../web/src/api.ts";
import { heldDraft, holdDraft, takeDrafts, type NewVideoDraft } from "../web/src/lib/newVideo.ts";

const video = (id: string): ItemPointer => ({ kind: "item", item: { id } });

afterEach(() => takeDrafts(() => {})());

test("a video handed off before New video opens keeps the deep link and first five distinct videos", () => {
  holdDraft("Make a trailer");
  holdDraft({ pointers: [video("a"), video("b")] });
  holdDraft({ pointers: ["b", "c", "a", "d", "e", "f"].map(video) });

  expect(heldDraft()).toEqual({
    body: "Make a trailer",
    pointers: ["a", "b", "c", "d", "e"].map(video),
  });
});

test("an open draft receives only the added videos, not a body override or a replay on reopening", () => {
  holdDraft("Original");
  const updates: NewVideoDraft[] = [];
  const close = takeDrafts((draft) => updates.push(draft));

  try {
    holdDraft({ pointers: [video("a"), video("a")] });
    holdDraft("New link");
  } finally {
    close();
  }

  expect(updates).toEqual([{ pointers: [video("a")] }, { body: "New link" }]);
  expect(heldDraft()).toEqual({});
});
