import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { Option, Schema } from "effect";
import * as React from "react";

import { itemNotFoundMessage } from "../src/core/errors.ts";
import { sceneId } from "../src/core/sceneSchema.ts";
import { WorkspaceConfig } from "../src/core/schema.ts";
import { LiveState } from "../web/src/lib/live.ts";
import { noop, restorePointerDragHost, setupPointerDragHost } from "./itemPointerDragSupport.ts";
import { renderEnglish } from "./renderEnglish.ts";

beforeAll(setupPointerDragHost);

afterAll(restorePointerDragHost);

test("only a missing route item replaces the load alert with a quiet explanation", async () => {
  const { ItemView } = await import("../web/src/views/ItemView.tsx");
  const { EditorContext } = await import("../web/src/lib/editor-context.ts");
  const { EditorSession } = await import("../web/src/lib/editor-session.ts");
  const hooks = await import("../web/src/hooks.ts");
  using live = spyOn(hooks, "useLive");
  using store = spyOn(React, "useSyncExternalStore");
  store.mockImplementation((_, snapshot) => snapshot());

  const id = sceneId("intro", "12345678", 1);

  const workspace = {
    name: "Studio",
    root: "/work",
    config: Schema.decodeSync(WorkspaceConfig)({ name: "Studio" }),
    formats: [],
    openFeedback: 0,
  };

  function failed(error: string) {
    const state = LiveState.Failed({ error, last: Option.none() });
    live.mockReturnValue({ state, data: undefined, reload: noop, setData: noop });
    const view = React.createElement(ItemView, { id, workspace });

    return renderEnglish(React.createElement(EditorContext, { value: new EditorSession() }, view));
  }

  const other = failed(itemNotFoundMessage("intro"));
  expect(other).toContain('role="alert"');
  expect(other).toContain("Item not found: intro");

  const missing = failed(itemNotFoundMessage(id));
  expect(missing).toContain("Can’t find this video");
  expect(missing).toContain("Its folder may have been deleted, moved or renamed.");
  expect(missing).not.toContain("Item not found");
  expect(missing).not.toContain('role="alert"');
});
