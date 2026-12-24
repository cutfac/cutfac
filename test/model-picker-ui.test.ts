import { expect, spyOn, test } from "bun:test";

import { act, createElement, createRef, Fragment, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";

import type { AgentStatus } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { modelPreferences } from "../web/src/lib/model-preferences.ts";
import { installFakeWindow, main } from "./canvasWindowDom.ts";
import { renderEnglish } from "./renderEnglish.ts";

installFakeWindow();

test("choosing Default while agents load clears a saved Antigravity model", async () => {
  const { ModelPicker } = await import("../web/src/components/editor/model-picker.tsx");
  const popover = await import("../web/src/components/ui/popover.tsx");
  const buttons = await import("../web/src/components/ui/button.tsx");
  using content = spyOn(popover, "PopoverContent");
  content.mockImplementation(({ children }) => createElement(Fragment, null, children));
  using button = spyOn(buttons, "Button");

  modelPreferences().save("antigravity", { model: "gemini-custom" });
  const chat = modelPreferences("/work", "clip");
  expect(chat.picks(undefined).antigravity).toEqual({ model: "gemini-custom" });
  renderEnglish(
    createElement(ModelPicker, {
      statuses: undefined,
      agent: "antigravity",
      picks: chat.picks(undefined),
      onPick: chat.save,
    }),
  );

  const defaults = button.mock.calls.filter(
    ([props]) => props.children === en.composer.models.defaultModel,
  );

  expect(defaults).toHaveLength(1);
  const action = defaults[0]?.[0];

  if (!action?.onClick || action.disabled)
    throw new Error("Expected an available Default model action");
  // SAFETY: The picker’s click handler takes no event.
  const choose = action.onClick as () => void;
  choose();
  const reopened = modelPreferences("/work", "clip");
  expect(reopened.chosen).toBe("antigravity");
  expect(reopened.picks(undefined).antigravity).toEqual({});
  expect(modelPreferences().picks(undefined).antigravity).toEqual({});
});

test("an open chat drops a retired Antigravity effort and accepts a replacement", async () => {
  const { useModelPicks } = await import("../web/src/hooks.ts");
  const host = main.document.createElement("div");
  const container: Pick<Element, "nodeType"> = host;
  // SAFETY: React only uses the node methods the fake DOM implements.
  const root = createRoot(container as Element);
  const model = "gemini-custom";
  const chat = createRef<ReturnType<typeof useModelPicks>>();

  function Chat({ efforts }: { efforts: string[] }) {
    const status: AgentStatus = {
      agent: "antigravity",
      installed: true,
      connected: true,
      efforts: [],
      models: [{ id: model, label: "Custom", efforts }],
    };

    const state = useModelPicks([status], "/work", "clip");
    useImperativeHandle(chat, () => state);

    return null;
  }

  try {
    await act(() => root.render(createElement(Chat, { efforts: ["low", "high"] })));
    await act(() => chat.current?.pick("antigravity", { model, effort: "high" }));
    await act(() => root.render(createElement(Chat, { efforts: ["low"] })));
    expect(chat.current?.picks.antigravity).toEqual({ model });
    await act(() => chat.current?.pick("antigravity", { model, effort: "low" }));
    expect(chat.current?.picks.antigravity).toEqual({ model, effort: "low" });
  } finally {
    await act(() => root.unmount());
  }
});
