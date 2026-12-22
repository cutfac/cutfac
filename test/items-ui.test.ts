import { expect, spyOn, test } from "bun:test";

import { toast } from "sonner";

import { en } from "../web/src/i18n/en.tsx";
import { flush } from "./canvasReloadSupport.ts";
import { installFakeWindow } from "./canvasWindowDom.ts";
import { episode } from "./editorTabsSupport.ts";
import { video } from "./itemPointerDragSupport.ts";

installFakeWindow();

const summary = (id: string) => ({ ...video, id, title: id });

const changed = (id: string) => episode(id, video.created);

test("bulk archive offers Undo only for successes and reports both stale and offline Undo failures", async () => {
  const { archiveItems } = await import("../web/src/lib/items.ts");
  const { api } = await import("../web/src/api.ts");
  const { StaleRevisionError } = await import("../web/src/api/client.ts");
  using errors = spyOn(toast, "error").mockReturnValue("");
  using success = spyOn(toast, "success").mockReturnValue("");
  using reads = spyOn(api, "item");
  reads.mockImplementation(async (id) => changed(id));

  using writes = spyOn(api, "updateItem").mockImplementation(async (id, patch) => {
    if (id === "moved")
      throw new StaleRevisionError({ part: "item", current: "moved", message: "Changed" });
    const item = changed(id);

    return {
      ...item,
      revisions: { ...item.revisions, item: `saved-${id}` },
      doc: { ...item.doc, status: patch.status ?? item.doc.status },
    };
  });

  await archiveItems(["one", "moved", "two"].map(summary), en);
  expect(errors.mock.calls.map(([message]) => message)).toEqual([en.item.staleWrite]);
  expect(success.mock.calls.map(([message]) => message)).toEqual([
    en.itemActions.archived(["one", "two"]),
  ]);
  const action = success.mock.calls[0]![1]?.action;

  if (!(action instanceof Object) || !("onClick" in action)) throw new Error("No Undo action");
  expect(action.label).toBe(en.itemActions.undo);
  writes
    .mockRejectedValueOnce(new Error("Offline"))
    .mockRejectedValueOnce(
      new StaleRevisionError({ part: "item", current: "moved", message: "Changed" }),
    );
  // SAFETY: The toast's Undo handler does not read the event.
  action.onClick({} as never);
  await flush();
  expect(writes.mock.calls.slice(3)).toEqual(
    ["one", "two"].map((id) => [
      id,
      { status: video.status },
      { owner: video.created!, item: `saved-${id}` },
    ]),
  );
  expect(
    errors.mock.calls
      .slice(1)
      .map(([message]) => message)
      .toSorted(),
  ).toEqual(["Offline", en.item.staleWrite].toSorted());
});

test("concurrent stale moves update one visible notice", async () => {
  const { moveItem } = await import("../web/src/lib/items.ts");
  const { api } = await import("../web/src/api.ts");
  const { StaleRevisionError } = await import("../web/src/api/client.ts");
  using errors = spyOn(toast, "error").mockReturnValue("");
  using reads = spyOn(api, "item");
  using writes = spyOn(api, "updateItem");
  reads.mockImplementation(async (id) => changed(id));

  writes.mockRejectedValue(
    new StaleRevisionError({ part: "item", current: "moved", message: "Changed" }),
  );

  await Promise.all(["first", "second"].map((id) => moveItem(summary(id), "archived")));
  expect(errors.mock.calls).toEqual([
    [en.item.staleWrite, { id: "stale-write" }],
    [en.item.staleWrite, { id: "stale-write" }],
  ]);
});
