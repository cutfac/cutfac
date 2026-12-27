import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";

import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import type { ConnectionReport, CutfacDesktop, CutfacOnboarding } from "../web/src/desktop.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import { Player } from "../web/src/lib/player.ts";
import { type FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";
import { saving } from "./editorTabsSupport.ts";

test("desktop recency follows focus, not tab creation or background clicks, even after reload", async () => {
  const { sessions, written } = saving();
  sessions.activate("a");
  sessions.activate("b");
  sessions.activate("c");
  sessions.activate("a");
  sessions.openInBackground("b");
  sessions.openInBackground("d");
  expect(sessions.recentTabs()).toEqual(["a", "c", "b", "d"]);
  sessions.closeTab("b");
  sessions.activate("c");
  await Promise.resolve();

  const reopened = new EditorSessions("/work", written.json);
  expect(reopened.recentTabs()).toEqual(["c", "a", "d"]);
  expect(reopened.tabs().ids).toEqual(["a", "c", "d"]);
});

test("show supersedes a saved playhead before mount and seeks immediately once mounted", () => {
  const player = new Player();
  player.restore(6, false);
  player.showAt(2.5);
  const detach = player.attachComposition(() => undefined);
  player.updateComposition(10, 1, 1 / 30);
  expect(player.getState().time).toBe(2.5);
  player.showAt(0);
  expect(player.getState().time).toBe(0);
  detach();
});

installFakeWindow();

type Headless = NonNullable<CutfacDesktop["headless"]>;

interface TestDesktop {
  headless?: Partial<Headless>;
}

const desktop: TestDesktop = {};

let original: typeof import("../web/src/desktop.ts");

beforeAll(async () => {
  original = { ...(await import("../web/src/desktop.ts")) };
  await import("../web/src/i18n/index.ts");
  mock.module("../web/src/desktop.ts", () => ({ ...original, desktop }));
});

afterAll(() => {
  mock.module("../web/src/desktop.ts", () => original);
});

function elements(node: FakeElement): FakeElement[] {
  return [node, ...node.children.flatMap(elements)];
}

async function mount(headless: Partial<Headless>) {
  desktop.headless = headless;
  const host = main.document.createElement("div");
  const container: Pick<Element, "nodeType"> = host;
  // SAFETY: React uses only the node operations implemented by FakeElement.
  const root = createRoot(container as Element);
  const switches = await import("../web/src/components/ui/switch.tsx");

  // FakeElement cannot dispatch a switch's native hidden checkbox change.
  const toggle = spyOn(switches, "Switch").mockImplementation((props) =>
    createElement("button", {
      "aria-label": props["aria-label"],
      "aria-checked": props.checked,
      disabled: props.disabled || props.readOnly,
      onClick: () => {
        // SAFETY: Connection switches use the checked value only, not Base UI event details.
        const change = props.onCheckedChange as (checked: boolean) => void;
        change(!props.checked);
      },
    }),
  );

  const previous = location.hash;

  const button = (label: string) => {
    const match = elements(host).find(
      (el) =>
        el.localName === "button" && (el.getAttribute("aria-label") ?? el.textContent) === label,
    );

    if (!match) throw new Error(`Missing ${label} in ${host.textContent}`);

    return match;
  };

  return {
    host,
    render: (node: ReactNode) => act(async () => root.render(node)),
    alert: () => elements(host).find((el) => el.getAttribute("role") === "alert")?.textContent,
    button,
    click: (label: string) =>
      act(async () => {
        const target = button(label);
        expect(target.hasAttribute("disabled")).toBe(false);
        const event = new Event("click", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "target", { value: target });
        host.dispatchEvent(event);
      }),
    [Symbol.asyncDispose]: async () => {
      await act(() => root.unmount());
      toggle.mockRestore();
      location.hash = previous;
      delete desktop.headless;
    },
  };
}

test("desktop reports focused tabs with an empty workspace name and cancels a routed seek on navigation", async () => {
  const { useDesktopControl } = await import("../web/src/components/desktop-control.tsx");
  const { sessions } = saving();
  sessions.activate("clip");
  const workspace = { root: "/work", name: "" };
  const reportState = mock<Headless["reportState"]>();
  const onShow = mock<Headless["onShow"]>(() => () => {});
  await using ui = await mount({ reportState, onShow });

  function Board() {
    const seek = useDesktopControl(
      {
        ...workspace,
        formats: [],
        openFeedback: 0,
        config: {
          name: "",
          paths: { formats: "formats", items: "items", learned: "learned" },
          agent: { default: "claude" },
        },
      },
      sessions,
      "clip",
    );

    return seek ? `${seek.id}:${seek.time}` : null;
  }

  location.hash = "#/board";
  await ui.render(createElement(Board));
  expect(reportState).toHaveBeenCalledWith({
    workspace,
    tabs: ["clip"],
    focusedItem: "clip",
    playhead: null,
    selection: null,
  });
  const show = onShow.mock.calls[0]![0];
  await act(() => show({ root: "/elsewhere", id: "clip", time: 3 }));
  expect(location.hash).toBe("#/board");
  expect(ui.host.textContent).toBe("");
  await act(() => show({ root: "/work", id: "clip", time: 0 }));
  expect(location.hash).toBe("#/item/clip");
  expect(ui.host.textContent).toBe("clip:0");
  await act(() => {
    location.hash = "#/board";
    dispatchEvent(new Event("hashchange"));
  });
  expect(ui.host.textContent).toBe("");
});

test("presence only shows working and connected clients in this workspace", async () => {
  const { AgentPresence } = await import("../web/src/components/desktop-control.tsx");
  const onPresence = mock<Headless["onPresence"]>(() => () => {});
  await using ui = await mount({ onPresence });
  await ui.render(createElement(AgentPresence, { root: "/work" }));
  const update = onPresence.mock.calls[0]![0];

  const record = {
    root: "/work",
    agent: "codex",
    working: true,
    clientInfo: { name: "Codex", version: "1" },
  };

  await act(() => update([record, { ...record, root: "/other" }]));
  expect(ui.host.textContent).toBe("Codex is working");
  await act(() => update([{ ...record, working: false }]));
  expect(ui.host.textContent).toBe("Codex connected");
});

const claude = { agent: "claude", detected: true, connected: false, off: false } as const;

const codex = { ...claude, agent: "codex" } as const;

const report: ConnectionReport = {
  server: "cutfac-dev",
  command: "/opt/cutfac connect",
  results: [claude, codex],
  notice: [],
  dismissed: false,
};

const choices = [
  { agent: "claude", enabled: true },
  { agent: "codex", enabled: false },
] as const;

const results = [
  { ...claude, connected: true },
  { ...codex, off: true },
];

const confirmed = { ...report, results, onboarding: { choices, results } };

const codexToggle = "Let Codex use Cutfac in any folder";

async function step(agents: CutfacOnboarding["agents"], onDone = mock()) {
  const { AgentStep } = await import("../web/src/components/onboarding/agent-step.tsx");

  const bridge: Pick<CutfacOnboarding, "agents" | "onFixOutput"> = {
    agents,
    onFixOutput: () => () => {},
  };

  // SAFETY: No installation or draft actions are available in these scenarios.
  return createElement(AgentStep, { onboarding: bridge as CutfacOnboarding, onDone });
}

test.each(["failed", "pending"])(
  "connections can be saved and continued with a %s readiness probe",
  async (state) => {
    const connections = mock(async () => report);
    const chooseConnections = mock<Headless["chooseConnections"]>(async () => confirmed);
    const onDone = mock();
    await using ui = await mount({ connections, chooseConnections });

    const agents = mock<CutfacOnboarding["agents"]>(() =>
      state === "failed" ? Promise.reject(new Error("Probe failed")) : new Promise(() => {}),
    );

    await ui.render(await step(agents, onDone));
    expect(ui.host.textContent).not.toContain("Connection choices saved.");
    await ui.click(codexToggle);
    await ui.click("Save connections");
    expect(chooseConnections.mock.calls).toEqual([[choices]]);
    expect(ui.host.textContent).toContain("Connection choices saved.");

    if (state === "failed") {
      await ui.click("Try again");
      expect(agents).toHaveBeenCalledTimes(2);
      expect(connections).toHaveBeenCalledTimes(1);
    }

    await ui.click("Next");
    expect(onDone.mock.calls).toEqual([[undefined]]);
  },
);

test("returning to the agent step restores confirmation until a choice changes", async () => {
  await using ui = await mount({ connections: async () => confirmed });
  await ui.render(await step(async () => []));
  expect(ui.host.textContent).toContain("Connection choices saved.");
  expect(ui.button("Next").hasAttribute("disabled")).toBe(false);
  expect(ui.button(codexToggle).getAttribute("aria-checked")).toBe("false");
  await ui.click(codexToggle);
  expect(ui.host.textContent).not.toContain("Connection choices saved.");
  expect(ui.button("Save connections").hasAttribute("disabled")).toBe(false);
});

test("returning shows a persisted connection failure until the user changes that choice", async () => {
  const failed = {
    ...confirmed,
    results: [claude, results[1]!],
    onboarding: { choices, results: [{ ...claude, error: "Cannot write config" }, results[1]!] },
  };

  await using ui = await mount({ connections: async () => failed });
  await ui.render(await step(async () => []));
  expect(ui.alert()).toContain("Claude Code: Cannot write config");
  expect(ui.button("Copy prompt for your agent").hasAttribute("disabled")).toBe(true);
  await ui.click("Let Claude Code use Cutfac in any folder");
  expect(ui.alert()).toBeUndefined();
  expect(ui.button("Save connections").hasAttribute("disabled")).toBe(false);
});

test.each([false, true])(
  "a failed Codex choice restores and retries enabled=%p",
  async (enabled) => {
    const current = { ...codex, connected: !enabled, off: enabled };
    const selection = [{ agent: codex.agent, enabled }];

    const failed = {
      ...report,
      results: [current],
      onboarding: { choices: selection, results: [{ ...current, error: "Locked config" }] },
    };

    const chooseConnections = mock<Headless["chooseConnections"]>(async () => failed);
    await using ui = await mount({ connections: async () => failed, chooseConnections });
    await ui.render(await step(async () => []));
    expect(ui.alert()).toContain("Codex: Locked config");
    expect(ui.button(codexToggle).getAttribute("aria-checked")).toBe(String(enabled));
    await ui.click("Try again");
    expect(chooseConnections).toHaveBeenCalledWith(selection);
  },
);

const focusWindow = () =>
  act(async () => {
    window.dispatchEvent(new Event("focus"));
  });

test("focus preserves an unpersisted save failure until live status verifies the choice", async () => {
  const current = { ...report, results: [codex] };

  const connections = mock<Headless["connections"]>()
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce({ ...report, results: [{ ...codex, off: true }] });

  await using ui = await mount({
    connections,
    chooseConnections: async () => ({
      ...report,
      results: [{ ...codex, error: "Cannot save preferences" }],
    }),
  });

  await ui.render(await step(async () => []));
  await ui.click(codexToggle);
  await ui.click("Save connections");
  expect(ui.alert()).toContain("Cannot save preferences");
  await focusWindow();
  expect(ui.alert()).toContain("Cannot save preferences");
  expect(ui.button(codexToggle).getAttribute("aria-checked")).toBe("false");
  await focusWindow();
  expect(ui.alert()).toBeUndefined();
  expect(ui.host.textContent).toContain("Connection choices saved.");
});

test("external changes supersede a verified onboarding choice", async () => {
  await using ui = await mount({
    connections: async () => ({
      ...confirmed,
      results: [results[0]!, { ...codex, connected: true }],
    }),
  });

  await ui.render(await step(async () => []));
  expect(ui.button(codexToggle).getAttribute("aria-checked")).toBe("true");
  expect(ui.alert()).toBeUndefined();
  expect(ui.button("Save connections").hasAttribute("disabled")).toBe(false);
});

test("settings reflects successful toggles and keeps transport and connection errors beside the agent", async () => {
  const { AiAgentsSection } = await import("../web/src/components/agent-connections-settings.tsx");
  const connected = { ...claude, connected: true };

  const setConnection = mock<Headless["setConnection"]>()
    .mockResolvedValueOnce({ ...report, results: [connected, codex] })
    .mockRejectedValueOnce(new Error("IPC unavailable"))
    .mockResolvedValueOnce({
      ...report,
      results: [{ ...connected, error: "Locked config" }, codex],
    });

  await using ui = await mount({ connections: async () => report, setConnection });
  await ui.render(
    createElement(AiAgentsSection, {
      agents: undefined,
      permissions: undefined,
      defaultAgent: undefined,
      agentsError: undefined,
      permissionsError: undefined,
      onReload() {},
    }),
  );
  const label = "Let Claude Code use Cutfac from its own chat";
  await ui.click(label);
  expect(setConnection).toHaveBeenCalledWith("claude", true);
  expect(ui.host.textContent).toContain("Connected. This agent can use Cutfac in any folder.");

  for (const detail of ["IPC unavailable", "Locked config"]) {
    await ui.click(label);
    expect(setConnection).toHaveBeenLastCalledWith("claude", false);
    expect(ui.alert()).toContain("Claude Code");
    expect(ui.alert()).toContain(detail);
  }
});

test("the connection notice stays visible until dismissal is persisted", async () => {
  const { ConnectionNotice } = await import("../web/src/components/agent-connections.tsx");

  const dismissNotice = mock<Headless["dismissNotice"]>()
    .mockRejectedValueOnce(new Error("Read only"))
    .mockResolvedValueOnce(undefined);

  await using ui = await mount({
    connections: async () => ({ ...confirmed, notice: ["claude"] }),
    dismissNotice,
  });

  await ui.render(createElement(ConnectionNotice));
  expect(ui.host.textContent).toContain("Claude Code");
  await ui.click("Dismiss");
  expect(ui.alert()).toContain("Read only");
  expect(ui.host.textContent).toContain("Claude Code");
  await ui.click("Dismiss");
  expect(ui.host.textContent).toBe("");
});

test("copy prompt connects only the selected agent and checks the server before reading app state", async () => {
  const { CopyPromptButton } = await import("../web/src/components/agent-connections.tsx");
  const writeText = mock(async (_text: string) => {});
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

  try {
    await using ui = await mount({});
    await ui.render(createElement(CopyPromptButton, { report, agent: "claude" }));
    await ui.click("Copy prompt for your agent");
    const prompt = writeText.mock.calls[0]![0];
    expect(prompt).toContain("/opt/cutfac connect --agent claude");
    expect(prompt).toMatch(
      /Restart Claude Code.*cutfac-dev is listed.*MCP servers.*get_skill.*workspace_overview.*get_app_state/s,
    );
  } finally {
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});
