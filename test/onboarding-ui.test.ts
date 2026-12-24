import { expect, test } from "bun:test";

import { Option } from "effect";

import type { AgentStatus } from "../web/src/api.ts";
import { agentsToConnect, asWebsite, needsStart, workingAgent } from "../web/src/lib/onboarding.ts";
import { installFakeWindow } from "./canvasWindowDom.ts";

installFakeWindow();

const status = (agent: AgentStatus["agent"], rest: Partial<AgentStatus>): AgentStatus => ({
  agent,
  installed: true,
  connected: false,
  models: [],
  efforts: [],
  ...rest,
});

test("a new workspace connects every recent agent that isn't connected yet", () => {
  const statuses = [
    status("claude", { outdated: { minimum: "2.2.0", update: "claude update" } }),
    status("codex", {}),
  ];

  expect(agentsToConnect(statuses)).toEqual(["codex"]);
  expect(agentsToConnect([status("claude", { connected: true })])).toEqual([]);
  expect(agentsToConnect([status("claude", { installed: false })])).toEqual([]);
});

test("only a workspace with nothing yet opens on its first template", () => {
  expect(needsStart(0, false, false)).toBe(true);
  expect(needsStart(1, false, false)).toBe(false);
  expect(needsStart(0, true, false)).toBe(false);
  expect(needsStart(0, false, true)).toBe(false);
});

test("a website typed without its scheme is read over https", () => {
  expect(asWebsite(" yourwebsite.com ")).toBe("https://yourwebsite.com");
  expect(asWebsite("http://example.com")).toBe("http://example.com");
  expect(asWebsite("  ")).toBe("");
});

test("the agent picked makes the videos while it is ready, else the first ready one", () => {
  expect(workingAgent(["claude", "codex"], Option.some("codex"))).toEqual(Option.some("codex"));
  expect(workingAgent(["claude"], Option.some("codex"))).toEqual(Option.some("claude"));
  expect(workingAgent([], Option.none())).toEqual(Option.none());
});

test("onboarding does not replace unavailable Antigravity with ready Claude", () => {
  expect(workingAgent(["claude"], Option.some("antigravity"))).toEqual(Option.none());
});

test("the composer queues work when the workspace default Antigravity is unavailable", async () => {
  const { preferredAgent } = await import("../web/src/components/editor/composer.tsx");

  const statuses = [
    status("claude", { connected: true }),
    status("antigravity", { installed: false }),
  ];

  expect(preferredAgent("antigravity", statuses)).toBe("queue");
});
