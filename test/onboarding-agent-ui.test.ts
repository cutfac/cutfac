import { expect, spyOn, test } from "bun:test";

import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";

import type { CutfacOnboarding, OnboardingDraft } from "../web/src/desktop.ts";
import { installFakeWindow, main } from "./canvasWindowDom.ts";

installFakeWindow();

const blocked = () => {
  throw new DOMException("Storage blocked", "SecurityError");
};

test("Welcome saves Antigravity before opening Make when browser storage is blocked", async () => {
  const step = await import("../web/src/components/onboarding/agent-step.tsx");
  const frame = await import("../web/src/components/onboarding/frame.tsx");
  const { Welcome } = await import("../web/src/views/Welcome.tsx");
  using agent = spyOn(step, "AgentStep").mockImplementation(() => createElement(Fragment));
  using mocks = new DisposableStack();

  mocks
    .use(spyOn(frame, "OnboardingFrame"))
    .mockImplementation(({ children }) => createElement(Fragment, null, children));
  mocks.use(spyOn(localStorage, "getItem")).mockImplementation(blocked);
  mocks.use(spyOn(localStorage, "setItem")).mockImplementation(blocked);

  const pending = Promise.withResolvers<void>();
  const saved: OnboardingDraft[] = [];

  const bridge: Pick<CutfacOnboarding, "draft" | "saveDraft"> = {
    draft: async () => undefined,
    saveDraft: (draft) => {
      saved.push(draft);

      return pending.promise;
    },
  };

  const container: Pick<Element, "nodeType"> = main.document.createElement("div");
  // SAFETY: React only uses the node methods the fake DOM implements.
  const root = createRoot(container as Element);
  const previous = location.hash;
  location.hash = "#/welcome/agent";

  try {
    // SAFETY: The agent step is stubbed; only the draft bridge is needed for navigation.
    const onboarding = bridge as CutfacOnboarding;
    await act(() => root.render(createElement(Welcome, { onboarding, step: "agent" })));
    const props = agent.mock.calls.at(-1)?.[0];

    if (!props) throw new Error("Welcome did not offer agent selection");
    await act(async () => {
      props.onDone("antigravity");
    });

    expect(saved.at(-1)).toMatchObject({ agent: "antigravity" });
    expect(location.hash).toBe("#/welcome/agent");
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    expect(location.hash).toBe("#/welcome/make");
  } finally {
    await act(() => root.unmount());
    location.hash = previous;
  }
});
