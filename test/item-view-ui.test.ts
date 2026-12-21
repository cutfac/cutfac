import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { Option, Schema } from "effect";
import * as React from "react";

import { itemNotFoundMessage } from "../src/core/errors.ts";
import { sceneId } from "../src/core/sceneSchema.ts";
import { WorkspaceConfig } from "../src/core/schema.ts";
import type { ItemDetail } from "../web/src/api.ts";
import { LiveState } from "../web/src/lib/live.ts";
import { episode } from "./editorTabsSupport.ts";
import { noop, restorePointerDragHost, setupPointerDragHost } from "./itemPointerDragSupport.ts";
import { renderEnglish } from "./renderEnglish.ts";

beforeAll(setupPointerDragHost);

afterAll(restorePointerDragHost);

const id = sceneId("intro", "12345678", 1);

const workspace = {
  name: "Studio",
  root: "/work",
  config: Schema.decodeSync(WorkspaceConfig)({ name: "Studio" }),
  formats: [],
  openFeedback: 0,
};

async function editor(item?: ItemDetail) {
  const { ItemView } = await import("../web/src/views/ItemView.tsx");
  const { EditorContext } = await import("../web/src/lib/editor-context.ts");
  const { EditorSession } = await import("../web/src/lib/editor-session.ts");
  const view = React.createElement(ItemView, { id, workspace });
  const session = new EditorSession();
  const hooks = await import("../web/src/hooks.ts");
  const stores = await import("../web/src/lib/item-store.ts");

  if (item) session.rememberItem(item);

  return (error: string) => {
    using store = spyOn(React, "useSyncExternalStore");
    store.mockImplementation((_, snapshot) => snapshot());
    using live = spyOn(hooks, "useLive");
    using loadItem = spyOn(stores, "useItemStore");
    loadItem.mockReturnValue({
      data: item,
      state: LiveState.Failed({ error, last: Option.fromUndefinedOr(item) }),
      reload: noop,
      legacyAccept: noop,
      dirty: false,
    });
    live.mockImplementation((_, _load, data) => {
      const state = LiveState.Failed({ error, last: Option.fromUndefinedOr(data) });

      return { state, data, reload: noop, setData: noop };
    });

    return renderEnglish(React.createElement(EditorContext, { value: session }, view));
  };
}

test("only a missing route item replaces the load alert with a quiet explanation", async () => {
  const failed = await editor();

  const other = failed(itemNotFoundMessage("intro"));
  expect(other).toContain('role="alert"');
  expect(other).toContain("Item not found: intro");

  const missing = failed(itemNotFoundMessage(id));
  expect(missing).toContain("Can’t find this video");
  expect(missing).toContain("Its folder may have been deleted, moved or renamed.");
  expect(missing).not.toContain("Item not found");
  expect(missing).not.toContain('role="alert"');
});

test("the stage hides only its own missing-item alert without clearing the playback error", async () => {
  const failed = await editor({
    ...episode(id),
    media: [{ kind: "image", name: "poster.jpg", size: 5, mtime: 1 }],
  });

  const dock = await import("../web/src/components/editor/planning-dock.tsx");
  const playback = await import("../web/src/components/editor/use-editor-playback.ts");
  using panels = spyOn(dock, "ItemDock");
  panels.mockImplementation(({ stage }) => React.createElement(React.Fragment, null, stage));
  using play = spyOn(playback, "useEditorPlayback");

  const other = failed(itemNotFoundMessage("intro"));
  expect(other).toContain('role="alert"');
  expect(other).toContain("Item not found: intro");

  const missing = failed(itemNotFoundMessage(id));
  expect(play.mock.results.at(-1)?.value).toMatchObject({ filmError: itemNotFoundMessage(id) });
  expect(missing).toContain("poster.jpg");
  expect(missing).not.toContain('role="alert"');
  expect(missing).not.toContain("Item not found");
});
