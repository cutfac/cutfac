import { expect, spyOn, test } from "bun:test";

import { act, createElement, type ReactNode } from "react";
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

const buttonByTitle = (root: FakeNode, title: string) =>
  elements(root).find(
    (node) => node.localName === "button" && node.getAttribute("title") === title,
  );

async function click(host: FakeElement, target: FakeElement | undefined) {
  expect(target).toBeDefined();
  await act(async () => {
    const event = new Event("click", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "target", { value: target });
    host.dispatchEvent(event);
  });
}

const resolveUpdate = (
  pending: { promise: Promise<AgentStatus[]>; resolve: (list: AgentStatus[]) => void },
  list: AgentStatus[],
) =>
  act(async () => {
    pending.resolve(list);
    await pending.promise;
  });

async function noteElement(agent: AgentStatus, onUpdated?: () => void) {
  const { OutdatedAgentNote } = await import("../web/src/components/outdated-agent.tsx");

  return createElement(OutdatedAgentNote, {
    status: agent,
    className: "note",
    ...(onUpdated !== undefined && { onUpdated }),
  });
}

async function showNote(agent: AgentStatus, onUpdated?: () => void) {
  const host = main.document.body.appendChild(main.document.createElement("div"));
  const container: Pick<Element, "nodeType"> = host;
  // SAFETY: React only uses the node methods the fake DOM implements.
  const root = createRoot(container as Element);

  const render = (node: ReactNode) =>
    act(async () => {
      root.render(node);
    });

  await render(await noteElement(agent, onUpdated));

  let disposed = false;

  const unmount = async () => {
    if (disposed) return;

    disposed = true;
    await act(async () => root.unmount());
    host.remove();
  };

  return { host, render, unmount, [Symbol.asyncDispose]: unmount };
}

test("an unconfirmed update shows the fallback command without publishing or notifying", async () => {
  const offeredCommand = `${command}@latest`;

  const offered = status({
    updateAvailable: { latest: "2.8.0", update: offeredCommand },
  });

  const required = status({
    version: "2.0.0",
    outdated: { minimum: "2.2.0", update: "claude update" },
  });

  const missingVersion: AgentStatus = {
    agent: "claude",
    installed: true,
    connected: true,
    models: [],
    efforts: [],
  };

  const cases: ReadonlyArray<{
    status: AgentStatus;
    command: string;
    answer?: ReadonlyArray<AgentStatus>;
    reject?: true;
  }> = [
    {
      status: offered,
      command: offeredCommand,
      answer: [
        status({
          version: "2.8.0",
          updateAvailable: { latest: "2.9.0", update: offeredCommand },
        }),
      ],
    },
    {
      status: offered,
      command: offeredCommand,
      answer: [
        status({
          version: "2.8.0",
          outdated: { minimum: "2.8.0", update: "claude update" },
        }),
      ],
    },
    { status: offered, command: offeredCommand, answer: [missingVersion] },
    { status: offered, command: offeredCommand, reject: true },
    { status: required, command: "claude update", reject: true },
  ];

  const { api } = await import("../web/src/api.ts");
  const hooks = await import("../web/src/hooks.ts");

  for (const item of cases) {
    const pending = Promise.withResolvers<AgentStatus[]>();
    using sent = spyOn(api, "updateAgent").mockReturnValue(pending.promise);
    using published = spyOn(hooks, "publishAgentStatuses");
    using success = spyOn(toast, "success").mockReturnValue("");
    const done: number[] = [];

    await using view = await showNote(item.status, () => done.push(1));
    await click(view.host, buttonByTitle(view.host, item.command));
    await act(async () => {
      if (item.reject) {
        pending.reject(new Error("offline"));
        await pending.promise.catch(() => undefined);
      } else {
        pending.resolve([...(item.answer ?? [])]);
        await pending.promise;
      }
    });

    const alert = elements(view.host).find((node) => node.getAttribute("role") === "alert");

    expect(sent.mock.calls).toEqual([[item.status.agent]]);
    expect(alert?.textContent).toContain(en.setup.updateFailed);
    expect(alert?.textContent).toContain(item.command);
    expect(published).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(done).toEqual([]);
  }
});

test("a newer offered update after dismissing a failure renders cleanly without the old alert", async () => {
  const failed = status({ updateAvailable: { latest: "3.0.0", update: command } });
  const newer = status({ updateAvailable: { latest: "3.1.0", update: command } });
  const pending = Promise.withResolvers<AgentStatus[]>();
  const { api } = await import("../web/src/api.ts");
  using sent = spyOn(api, "updateAgent").mockReturnValue(pending.promise);

  await using view = await showNote(failed);
  await click(view.host, buttonByTitle(view.host, command));
  await resolveUpdate(pending, [failed]);

  expect(sent.mock.calls).toEqual([["claude"]]);
  expect(elements(view.host).some((node) => node.getAttribute("role") === "alert")).toBe(true);

  await click(view.host, buttonByTitle(view.host, en.setup.dismissUpdate("Claude Code")));
  expect(view.host.textContent).toBe("");

  await view.render(await noteElement(newer));

  expect(view.host.textContent).toContain(
    en.setup.agentUpdateAvailable("Claude Code", "2.1.0", "3.1.0"),
  );
  expect(elements(view.host).some((node) => node.getAttribute("role") === "alert")).toBe(false);
});

test("unmounting mid-update still publishes the refreshed status", async () => {
  const offered = status({ updateAvailable: { latest: "5.1.0", update: command } });

  const updated = status({ version: "5.1.0" });
  const pending = Promise.withResolvers<AgentStatus[]>();
  const { api } = await import("../web/src/api.ts");
  const hooks = await import("../web/src/hooks.ts");
  using sent = spyOn(api, "updateAgent").mockReturnValue(pending.promise);
  using published = spyOn(hooks, "publishAgentStatuses");
  using success = spyOn(toast, "success").mockReturnValue("");
  const done: number[] = [];

  await using view = await showNote(offered, () => done.push(1));
  await click(view.host, buttonByTitle(view.host, command));
  await view.unmount();
  await resolveUpdate(pending, [updated]);

  expect(sent.mock.calls).toEqual([["claude"]]);
  expect(published.mock.calls).toEqual([[[updated]]]);
  expect(done).toEqual([1]);
  expect(success.mock.calls.map(([message]) => message)).toEqual([
    en.setup.agentUpdated("Claude Code", "5.1.0"),
  ]);
});

test("a superseded same-agent completion does not publish, notify, or toast", async () => {
  const first = status({ updateAvailable: { latest: "7.0.0", update: command } });
  const second = status({ updateAvailable: { latest: "7.1.0", update: command } });
  const firstUpdated = status({ version: "7.0.0" });
  const secondUpdated = status({ version: "7.1.0" });
  const firstPending = Promise.withResolvers<AgentStatus[]>();
  const secondPending = Promise.withResolvers<AgentStatus[]>();
  const { api } = await import("../web/src/api.ts");
  const hooks = await import("../web/src/hooks.ts");

  using sent = spyOn(api, "updateAgent")
    .mockReturnValueOnce(firstPending.promise)
    .mockReturnValueOnce(secondPending.promise);

  using published = spyOn(hooks, "publishAgentStatuses");
  using success = spyOn(toast, "success").mockReturnValue("");
  const done: string[] = [];

  await using firstView = await showNote(first, () => done.push("first"));
  await using secondView = await showNote(second, () => done.push("second"));
  await click(firstView.host, buttonByTitle(firstView.host, command));
  await click(secondView.host, buttonByTitle(secondView.host, command));

  await resolveUpdate(secondPending, [secondUpdated]);
  await resolveUpdate(firstPending, [firstUpdated]);

  expect(sent.mock.calls).toEqual([["claude"], ["claude"]]);
  expect(published.mock.calls).toEqual([[[secondUpdated]]]);
  expect(done).toEqual(["second"]);
  expect(success.mock.calls.map(([message]) => message)).toEqual([
    en.setup.agentUpdated("Claude Code", "7.1.0"),
  ]);
});

test("a superseded same-agent rejection hides its failure instead of showing an alert", async () => {
  const first = status({ updateAvailable: { latest: "7.4.0", update: command } });
  const second = status({ updateAvailable: { latest: "7.5.0", update: command } });
  const secondUpdated = status({ version: "7.5.0" });
  const firstPending = Promise.withResolvers<AgentStatus[]>();
  const secondPending = Promise.withResolvers<AgentStatus[]>();
  const { api } = await import("../web/src/api.ts");

  using sent = spyOn(api, "updateAgent")
    .mockReturnValueOnce(firstPending.promise)
    .mockReturnValueOnce(secondPending.promise);

  using success = spyOn(toast, "success").mockReturnValue("");

  await using firstView = await showNote(first);
  await using secondView = await showNote(second);
  await click(firstView.host, buttonByTitle(firstView.host, command));
  await click(secondView.host, buttonByTitle(secondView.host, command));

  await resolveUpdate(secondPending, [secondUpdated]);
  await act(async () => {
    firstPending.reject(new Error("offline"));
    await firstPending.promise.catch(() => undefined);
  });

  expect(sent.mock.calls).toEqual([["claude"], ["claude"]]);
  expect(success).toHaveBeenCalledTimes(1);
  expect(elements(firstView.host).some((node) => node.getAttribute("role") === "alert")).toBe(
    false,
  );
  expect(firstView.host.textContent).not.toContain(en.setup.updateFailed);
  expect(buttonByTitle(firstView.host, command)?.getAttribute("disabled")).toBeNull();
});

test("independent concurrent updates both notify while the later one refreshes shared status", async () => {
  const claudeOffered = status({ updateAvailable: { latest: "7.2.0", update: command } });
  const claudeUpdated = status({ version: "7.2.0" });

  const codexOffered = status({
    agent: "codex",
    updateAvailable: { latest: "7.3.0", update: "brew upgrade codex" },
  });

  const codexUpdated = status({ agent: "codex", version: "7.3.0" });
  const claudeList = [claudeUpdated];
  const codexList = [codexUpdated];
  const freshList = [claudeUpdated, codexUpdated];
  const claudePending = Promise.withResolvers<AgentStatus[]>();
  const codexPending = Promise.withResolvers<AgentStatus[]>();
  const refresh = Promise.withResolvers<AgentStatus[]>();
  const { api } = await import("../web/src/api.ts");
  const hooks = await import("../web/src/hooks.ts");

  using sent = spyOn(api, "updateAgent").mockImplementation((agent) =>
    agent === "claude" ? claudePending.promise : codexPending.promise,
  );

  using agents = spyOn(api, "agents").mockReturnValue(refresh.promise);
  using published = spyOn(hooks, "publishAgentStatuses");
  using success = spyOn(toast, "success").mockReturnValue("");
  const done: string[] = [];

  await using claude = await showNote(claudeOffered, () => done.push("claude"));
  await using codex = await showNote(codexOffered, () => done.push("codex"));
  await click(claude.host, buttonByTitle(claude.host, command));
  await click(codex.host, buttonByTitle(codex.host, "brew upgrade codex"));

  await resolveUpdate(codexPending, codexList);

  expect(published.mock.calls).toEqual([[codexList]]);
  expect(done).toEqual(["codex"]);
  expect(success.mock.calls.map(([message]) => message)).toEqual([
    en.setup.agentUpdated("Codex", "7.3.0"),
  ]);

  await resolveUpdate(claudePending, claudeList);

  expect(sent.mock.calls).toEqual([["claude"], ["codex"]]);
  expect(agents).toHaveBeenCalledTimes(1);
  expect(published).not.toHaveBeenCalledWith(claudeList);
  expect(published.mock.calls).toEqual([[codexList]]);
  expect(done).toEqual(["codex", "claude"]);
  expect(success.mock.calls.map(([message]) => message)).toEqual([
    en.setup.agentUpdated("Codex", "7.3.0"),
    en.setup.agentUpdated("Claude Code", "7.2.0"),
  ]);

  await resolveUpdate(refresh, freshList);

  expect(published.mock.calls).toEqual([[codexList], [freshList]]);
});

test("a shared status refresh during an update publishes fresh statuses instead of the stale list", async () => {
  const offered = status({ updateAvailable: { latest: "6.0.0", update: command } });

  const staleUpdateList = [status({ version: "6.0.0" })];
  const interveningList = [status({ version: "2.1.0" })];
  const freshList = [status({ version: "6.0.0" }), status({ agent: "codex", version: "2.1.0" })];
  const update = Promise.withResolvers<AgentStatus[]>();
  const refresh = Promise.withResolvers<AgentStatus[]>();
  const { api } = await import("../web/src/api.ts");
  const hooks = await import("../web/src/hooks.ts");
  using sent = spyOn(api, "updateAgent").mockReturnValue(update.promise);
  using agents = spyOn(api, "agents").mockReturnValue(refresh.promise);
  using published = spyOn(hooks, "publishAgentStatuses");
  using success = spyOn(toast, "success").mockReturnValue("");
  const done: number[] = [];

  await using view = await showNote(offered, () => done.push(1));
  await click(view.host, buttonByTitle(view.host, command));

  await act(async () => {
    hooks.publishAgentStatuses(interveningList);
  });

  expect(published.mock.calls).toEqual([[interveningList]]);

  await resolveUpdate(update, staleUpdateList);

  expect(sent.mock.calls).toEqual([["claude"]]);
  expect(agents).toHaveBeenCalledTimes(1);
  expect(published).not.toHaveBeenCalledWith(staleUpdateList);
  expect(published.mock.calls).toEqual([[interveningList]]);

  await resolveUpdate(refresh, freshList);

  expect(published.mock.calls).toEqual([[interveningList], [freshList]]);
  expect(done).toEqual([1]);
  expect(success.mock.calls.map(([message]) => message)).toEqual([
    en.setup.agentUpdated("Claude Code", "6.0.0"),
  ]);
});

test("a recovery refresh does not publish a fresh list overtaken by a newer status publication", async () => {
  const offered = status({ updateAvailable: { latest: "6.2.0", update: command } });

  const staleUpdateList = [status({ version: "6.2.0" })];
  const interveningList = [status({ version: "2.1.0" })];
  const laterList = [status({ version: "6.2.0" }), status({ agent: "codex", version: "2.2.0" })];
  const freshList = [status({ version: "6.2.0" })];
  const update = Promise.withResolvers<AgentStatus[]>();
  const refresh = Promise.withResolvers<AgentStatus[]>();
  const { api } = await import("../web/src/api.ts");
  const hooks = await import("../web/src/hooks.ts");
  using sent = spyOn(api, "updateAgent").mockReturnValue(update.promise);
  using agents = spyOn(api, "agents").mockReturnValue(refresh.promise);
  using published = spyOn(hooks, "publishAgentStatuses");
  using success = spyOn(toast, "success").mockReturnValue("");
  const done: number[] = [];

  await using view = await showNote(offered, () => done.push(1));
  await click(view.host, buttonByTitle(view.host, command));
  await act(async () => {
    hooks.publishAgentStatuses(interveningList);
  });
  await resolveUpdate(update, staleUpdateList);

  expect(agents).toHaveBeenCalledTimes(1);
  expect(published).not.toHaveBeenCalledWith(staleUpdateList);

  await act(async () => {
    hooks.publishAgentStatuses(laterList);
  });
  await resolveUpdate(refresh, freshList);

  expect(sent.mock.calls).toEqual([["claude"]]);
  expect(published.mock.calls).toEqual([[interveningList], [laterList]]);
  expect(done).toEqual([1]);
  expect(success.mock.calls.map(([message]) => message)).toEqual([
    en.setup.agentUpdated("Claude Code", "6.2.0"),
  ]);
});

test("a recovery refresh waits for an earlier in-flight agent check before fetching fresh statuses", async () => {
  const offered = status({ updateAvailable: { latest: "6.1.0", update: command } });

  const staleUpdateList = [status({ version: "6.1.0" })];
  const interveningList = [status({ version: "2.1.0" })];
  const oldList = [status({ version: "7.0.0" })];
  const freshList = [status({ version: "6.1.0" }), status({ agent: "codex", version: "2.1.0" })];
  const update = Promise.withResolvers<AgentStatus[]>();
  const oldCheck = Promise.withResolvers<AgentStatus[]>();
  const freshCheck = Promise.withResolvers<AgentStatus[]>();
  const { api } = await import("../web/src/api.ts");
  const hooks = await import("../web/src/hooks.ts");
  using sent = spyOn(api, "updateAgent").mockReturnValue(update.promise);

  using agents = spyOn(api, "agents")
    .mockReturnValueOnce(oldCheck.promise)
    .mockReturnValueOnce(freshCheck.promise);

  using published = spyOn(hooks, "publishAgentStatuses");
  using success = spyOn(toast, "success").mockReturnValue("");
  const done: number[] = [];

  const pendingAgents = hooks.checkAgents();
  await using view = await showNote(offered, () => done.push(1));
  await click(view.host, buttonByTitle(view.host, command));

  await act(async () => {
    hooks.publishAgentStatuses(interveningList);
  });

  expect(agents).toHaveBeenCalledTimes(1);
  expect(published.mock.calls).toEqual([[interveningList]]);

  await resolveUpdate(update, staleUpdateList);

  expect(sent.mock.calls).toEqual([["claude"]]);
  expect(agents).toHaveBeenCalledTimes(1);
  expect(published).not.toHaveBeenCalledWith(staleUpdateList);
  expect(published.mock.calls).toEqual([[interveningList]]);

  await act(async () => {
    oldCheck.resolve(oldList);
    await pendingAgents;
  });

  expect(agents).toHaveBeenCalledTimes(2);
  expect(published.mock.calls).toEqual([[interveningList]]);

  await resolveUpdate(freshCheck, freshList);

  expect(agents).toHaveBeenCalledTimes(2);
  expect(published).not.toHaveBeenCalledWith(staleUpdateList);
  expect(published).not.toHaveBeenCalledWith(oldList);
  expect(published.mock.calls).toEqual([[interveningList], [freshList]]);
  expect(done).toEqual([1]);
  expect(success.mock.calls.map(([message]) => message)).toEqual([
    en.setup.agentUpdated("Claude Code", "6.1.0"),
  ]);
});
