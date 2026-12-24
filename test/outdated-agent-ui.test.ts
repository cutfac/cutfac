import { expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";

import type { AgentStatus } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { FakeElement, installFakeWindow, main, type FakeNode } from "./canvasWindowDom.ts";

installFakeWindow();

const command = "npm i -g @anthropic-ai/claude-code";

const status = (rest: Partial<AgentStatus> = {}): AgentStatus => ({
  agent: "claude",
  installed: true,
  connected: true,
  models: [],
  efforts: [],
  version: "2.1.0",
  ...rest,
});

const elements = (root: FakeNode): FakeElement[] =>
  root.childNodes.flatMap((node) => (node instanceof FakeElement ? [node, ...elements(node)] : []));

const buttons = (root: FakeNode) => elements(root).filter((node) => node.localName === "button");

const buttonByTitle = (root: FakeNode, title: string) =>
  buttons(root).find((node) => node.getAttribute("title") === title);

async function click(host: FakeElement, target: FakeElement | undefined) {
  expect(target).toBeDefined();
  await act(async () => {
    const event = new Event("click", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "target", { value: target });
    host.dispatchEvent(event);
  });
}

async function showNote(agent: AgentStatus, onUpdated?: () => void) {
  const { OutdatedAgentNote } = await import("../web/src/components/outdated-agent.tsx");
  const host = main.document.body.appendChild(main.document.createElement("div"));
  const container: Pick<Element, "nodeType"> = host;
  // SAFETY: React only uses the node methods the fake DOM implements.
  const root = createRoot(container as Element);

  await act(async () => {
    root.render(
      createElement(OutdatedAgentNote, {
        status: agent,
        className: "note",
        ...(onUpdated !== undefined && { onUpdated }),
      }),
    );
  });

  return {
    host,
    async [Symbol.asyncDispose]() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

const hasCursorPointer = (root: FakeNode) =>
  elements(root).some((node) =>
    (node.getAttribute("class") ?? "").split(/\s+/).includes("cursor-pointer"),
  );

test("a required outdated notice wins over an available update and has no dismiss", async () => {
  const stale = status({
    outdated: { minimum: "2.2.0", update: "claude update" },
    updateAvailable: { latest: "2.3.0", update: "claude update --latest" },
  });

  await using view = await showNote(stale);
  const actions = buttons(view.host);

  expect(view.host.textContent).toContain(en.setup.agentOutdated("Claude Code", "2.1.0", "2.2.0"));
  expect(view.host.textContent).not.toContain(
    en.setup.agentUpdateAvailable("Claude Code", "2.1.0", "2.3.0"),
  );
  expect(actions.map((node) => node.getAttribute("title"))).toEqual(["claude update"]);
  expect(actions[0]?.textContent).toBe(en.onboarding.agent.fix.outdated);
  expect(
    elements(view.host).some(
      (node) => node.getAttribute("aria-label") === en.setup.dismissUpdate("Claude Code"),
    ),
  ).toBe(false);
  expect(hasCursorPointer(view.host)).toBe(false);
});

test("an agent with no reported version shows no update note", async () => {
  const unknown: AgentStatus = {
    agent: "claude",
    installed: true,
    connected: true,
    models: [],
    efforts: [],
    updateAvailable: { latest: "2.4.0", update: command },
  };

  await using view = await showNote(unknown);

  expect(view.host.textContent).toBe("");
  expect(buttons(view.host)).toEqual([]);
});

test("an available update renders a subtle selectable row with update and dismiss actions", async () => {
  const offered = status({ updateAvailable: { latest: "2.4.0", update: command } });

  await using view = await showNote(offered);

  const message = elements(view.host).find(
    (node) => node.textContent === en.setup.agentUpdateAvailable("Claude Code", "2.1.0", "2.4.0"),
  );

  const actions = buttons(view.host);
  const dismissLabel = en.setup.dismissUpdate("Claude Code");

  expect(message?.getAttribute("class")).toContain("select-text");
  expect(actions.map((node) => node.getAttribute("title"))).toEqual([command, dismissLabel]);
  expect(actions[0]?.textContent).toBe(en.onboarding.agent.fix.outdated);
  expect(actions[1]?.getAttribute("aria-label")).toBe(dismissLabel);
  expect(
    actions[1]?.childNodes.some((node) => node instanceof FakeElement && node.localName === "svg"),
  ).toBe(true);
  expect(hasCursorPointer(view.host)).toBe(false);
});

test("dismissing an update hides it across remounts until a newer version arrives", async () => {
  const offered = status({ updateAvailable: { latest: "2.5.0", update: command } });

  await using first = await showNote(offered);
  await click(first.host, buttonByTitle(first.host, en.setup.dismissUpdate("Claude Code")));
  expect(first.host.textContent).toBe("");
  expect(buttons(first.host)).toEqual([]);

  await using remounted = await showNote(offered);
  expect(remounted.host.textContent).toBe("");

  await using newer = await showNote(
    status({ updateAvailable: { latest: "2.6.0", update: command } }),
  );

  expect(newer.host.textContent).toContain(
    en.setup.agentUpdateAvailable("Claude Code", "2.1.0", "2.6.0"),
  );

  await using otherAgent = await showNote(
    status({ agent: "codex", updateAvailable: { latest: "2.5.0", update: "brew upgrade codex" } }),
  );

  expect(otherAgent.host.textContent).toContain(
    en.setup.agentUpdateAvailable("Codex", "2.1.0", "2.5.0"),
  );
});

test("update and dismiss controls name and describe the notice message", async () => {
  const offered = status({
    version: "2.1.0",
    updateAvailable: { latest: "5.4.0", update: command },
  });

  await using view = await showNote(offered);

  const message = elements(view.host).find(
    (node) => node.textContent === en.setup.agentUpdateAvailable("Claude Code", "2.1.0", "5.4.0"),
  );

  const id = message?.getAttribute("id") ?? "";
  const actions = buttons(view.host);
  const dismissLabel = en.setup.dismissUpdate("Claude Code");

  expect(id).not.toBe("");
  expect(actions).toHaveLength(2);
  expect(actions[0]?.getAttribute("aria-describedby")).toBe(id);
  expect(actions[1]?.getAttribute("aria-describedby")).toBe(id);
  expect(actions[1]?.getAttribute("aria-label")).toBe(dismissLabel);
  expect(actions[1]?.getAttribute("title")).toBe(dismissLabel);
  expect(dismissLabel).toContain("Claude Code");
});

test("updating an available version publishes the verified statuses and reports success", async () => {
  const offered = status({ updateAvailable: { latest: "2.7.0", update: command } });
  const updated = status({ version: "2.7.0" });
  const pending = Promise.withResolvers<AgentStatus[]>();
  const { api } = await import("../web/src/api.ts");
  const hooks = await import("../web/src/hooks.ts");
  using sent = spyOn(api, "updateAgent").mockReturnValue(pending.promise);
  using published = spyOn(hooks, "publishAgentStatuses");
  using success = spyOn(toast, "success").mockReturnValue("");
  const done: number[] = [];

  await using view = await showNote(offered, () => done.push(1));
  await click(view.host, buttonByTitle(view.host, command));
  await act(async () => {
    pending.resolve([updated]);
    await pending.promise;
  });

  expect(sent.mock.calls).toEqual([["claude"]]);
  expect(published.mock.calls).toEqual([[[updated]]]);
  expect(done).toEqual([1]);
  expect(success.mock.calls.map(([message]) => message)).toEqual([
    en.setup.agentUpdated("Claude Code", "2.7.0"),
  ]);
});

test("a required update succeeds when an optional update remains available", async () => {
  const required = status({
    version: "2.1.0",
    outdated: { minimum: "2.2.0", update: "claude update" },
  });

  const next = status({
    version: "2.3.0",
    updateAvailable: { latest: "5.0.0", update: "claude update" },
  });

  const pending = Promise.withResolvers<AgentStatus[]>();
  const { api } = await import("../web/src/api.ts");
  const hooks = await import("../web/src/hooks.ts");
  using sent = spyOn(api, "updateAgent").mockReturnValue(pending.promise);
  using published = spyOn(hooks, "publishAgentStatuses");
  using success = spyOn(toast, "success").mockReturnValue("");
  const done: number[] = [];

  await using view = await showNote(required, () => done.push(1));
  await click(view.host, buttonByTitle(view.host, "claude update"));
  await act(async () => {
    pending.resolve([next]);
    await pending.promise;
  });

  expect(sent.mock.calls).toEqual([["claude"]]);
  expect(published.mock.calls).toEqual([[[next]]]);
  expect(done).toEqual([1]);
  expect(success.mock.calls.map(([message]) => message)).toEqual([
    en.setup.agentUpdated("Claude Code", "2.3.0"),
  ]);
  expect(elements(view.host).some((node) => node.getAttribute("role") === "alert")).toBe(false);
});

test("an unchanged version below the advertised target shows the fallback command", async () => {
  const offeredCommand = "brew upgrade codex";

  const offered = status({
    agent: "codex",
    version: "2.1.0",
    updateAvailable: { latest: "2.8.0", update: offeredCommand },
  });

  const unchanged = status({ agent: "codex", version: "2.1.0" });
  const pending = Promise.withResolvers<AgentStatus[]>();
  const { api } = await import("../web/src/api.ts");
  const hooks = await import("../web/src/hooks.ts");
  using sent = spyOn(api, "updateAgent").mockReturnValue(pending.promise);
  using published = spyOn(hooks, "publishAgentStatuses");
  using success = spyOn(toast, "success").mockReturnValue("");
  const done: number[] = [];

  await using view = await showNote(offered, () => done.push(1));
  await click(view.host, buttonByTitle(view.host, offeredCommand));
  await act(async () => {
    pending.resolve([unchanged]);
    await pending.promise;
  });

  const alert = elements(view.host).find((node) => node.getAttribute("role") === "alert");

  expect(sent.mock.calls).toEqual([["codex"]]);
  expect(alert?.textContent).toContain(en.setup.updateFailed);
  expect(alert?.textContent).toContain(offeredCommand);
  expect(published).not.toHaveBeenCalled();
  expect(success).not.toHaveBeenCalled();
  expect(done).toEqual([]);
});
