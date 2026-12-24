import { expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act, createElement, createRef, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";

import { installFakeWindow, main } from "./canvasWindowDom.ts";

installFakeWindow();

test("failed import discovery can retry without delegating Antigravity's work", async () => {
  const { api } = await import("../web/src/api.ts");
  const { useImportAgent } = await import("../web/src/components/import-agent.tsx");
  using discovery = spyOn(api, "agents");
  discovery
    .mockRejectedValueOnce(new Error("Agent discovery failed"))
    .mockResolvedValue([
      { agent: "codex", installed: true, connected: true, models: [], efforts: [] },
    ]);

  const choice = createRef<ReturnType<typeof useImportAgent>>();

  function Picker() {
    const state = useImportAgent("antigravity");
    useImperativeHandle(choice, () => state);

    return null;
  }

  const container: Pick<Element, "nodeType"> = main.document.createElement("div");
  // SAFETY: React only uses the node methods the fake DOM implements.
  const root = createRoot(container as Element);

  try {
    await act(() => root.render(createElement(Picker)));
    expect(choice.current).toMatchObject({ loading: false, failed: true, agent: Option.none() });

    await act(() => choice.current?.retry());
    expect(choice.current).toMatchObject({ loading: false, failed: false, agent: Option.none() });
    expect(choice.current?.available.map(({ agent }) => agent)).toEqual(["codex"]);

    await act(() => choice.current?.choose("codex"));
    expect(choice.current?.agent).toEqual(Option.some("codex"));
  } finally {
    await act(() => root.unmount());
  }
});
