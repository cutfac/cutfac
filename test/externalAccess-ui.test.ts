import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";

import { act, createElement, Fragment, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import type {
  ConnectionReport,
  CutfacDesktop,
  ExternalAccessSnapshot,
} from "../web/src/desktop.ts";
import { type FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";

installFakeWindow();

type Headless = NonNullable<CutfacDesktop["headless"]>;

interface TestDesktop extends Pick<
  CutfacDesktop,
  "onLicenseChange" | "onLicenseKeyRequest" | "onQuitting" | "followUp"
> {
  headless?: Partial<Headless>;
}

const desktop: TestDesktop = {
  followUp: () => null,
  onLicenseChange: () => () => {},
  onLicenseKeyRequest: () => () => {},
  onQuitting: () => () => {},
};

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
  const previous = location.hash;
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
      disabled: props.disabled || props.readOnly,
      onClick: () => {
        // SAFETY: These switches only use the checked value.
        const change = props.onCheckedChange as (checked: boolean) => void;
        change(!props.checked);
      },
    }),
  );

  return {
    host,
    render: (node: ReactNode) => act(async () => root.render(node)),
    alert: () => elements(host).find((el) => el.getAttribute("role") === "alert")?.textContent,
    click: (label: string) =>
      act(async () => {
        const target = elements(host).find(
          (el) =>
            el.localName === "button" &&
            (el.getAttribute("aria-label") ?? el.textContent) === label,
        );

        if (!target) throw new Error(`Missing ${label} in ${host.textContent}`);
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

const request = {
  id: "a",
  clientKey: "client:studio",
  label: "Studio",
  operation: "state",
} as const;

test.each(["", "#/start"])("approval is visible while the workspace loads at %p", async (hash) => {
  const { App } = await import("../web/src/App.tsx");
  const start = await import("../web/src/views/Start.tsx");
  using page = spyOn(start, "Start");
  using network = spyOn(globalThis, "fetch");
  page.mockImplementation(() => createElement("main", null, "Start"));
  network.mockReturnValue(new Promise<Response>(() => {}));
  const onApprovalRequests = mock<Headless["onApprovalRequests"]>(() => () => {});
  await using ui = await mount({ onApprovalRequests });
  location.hash = hash;
  await ui.render(createElement(App));
  expect(ui.host.textContent).toBe(hash ? "Start" : "");
  await act(() => onApprovalRequests.mock.calls[0]?.[0]([request]));
  expect(ui.host.textContent).toContain("Studio wants to connect");
});

test("allowing a client refreshes the already open approved list", async () => {
  const { ExternalAccessApproval } =
    await import("../web/src/components/external-access-approval.tsx");

  const { ExternalAccessControls } =
    await import("../web/src/components/external-access-settings.tsx");

  const onApprovalRequests = mock<Headless["onApprovalRequests"]>(() => () => {});

  const client = {
    key: request.clientKey,
    label: request.label,
    source: "user",
    approvedAt: 1,
  } as const;

  const approvedClients: (typeof client)[] = [];

  await using ui = await mount({
    onApprovalRequests,
    externalAccess: async () => ({ enabled: true, approvedClients: [...approvedClients] }),
    respondApproval: async ({ allow }) => {
      if (allow) approvedClients.push(client);
    },
  });

  await ui.render(
    createElement(
      Fragment,
      null,
      createElement(ExternalAccessControls),
      createElement(ExternalAccessApproval),
    ),
  );
  expect(ui.host.textContent).toContain("No external clients approved yet.");
  await act(() => onApprovalRequests.mock.calls[0]![0]([request]));
  await ui.click("Allow");
  expect(elements(ui.host).some((el) => el.getAttribute("aria-label") === "Revoke Studio")).toBe(
    true,
  );
});

test("settings reflects confirmed access changes, retries failed revocation and refreshes after connecting", async () => {
  const { AiAgentsSection } = await import("../web/src/components/agent-connections-settings.tsx");
  const codex = { agent: "codex", detected: true, connected: false, off: false } as const;

  const report: ConnectionReport = {
    server: "cutfac-dev",
    command: "/opt/cutfac connect",
    results: [codex],
    notice: [],
    dismissed: false,
  };

  const client = { key: "client:studio", label: "Studio", source: "user", approvedAt: 1 } as const;
  const initial: ExternalAccessSnapshot = { enabled: true, approvedClients: [client] };

  const externalAccess = mock<Headless["externalAccess"]>()
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce({
      enabled: true,
      approvedClients: [
        {
          key: "agent:codex",
          label: "codex cli",
          agent: "codex",
          approvedAt: 2,
          source: "preapproved",
        },
      ],
    });

  const setExternalAccess = mock<Headless["setExternalAccess"]>()
    .mockResolvedValueOnce({ ...initial, enabled: false })
    .mockRejectedValueOnce(new Error("IPC unavailable"))
    .mockResolvedValueOnce(initial);

  const revokeExternalClient = mock<Headless["revokeExternalClient"]>()
    .mockRejectedValueOnce(new Error("Read only"))
    .mockResolvedValueOnce({ enabled: true, approvedClients: [] });

  await using ui = await mount({
    connections: async () => report,
    setConnection: async () => ({ ...report, results: [{ ...codex, connected: true }] }),
    externalAccess,
    setExternalAccess,
    revokeExternalClient,
  });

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
  const toggle = "Allow external agents to connect to Cutfac";
  await ui.click(toggle);
  expect(setExternalAccess).toHaveBeenCalledWith(false);
  expect(ui.host.textContent).toContain("External agents cannot connect");
  await ui.click(toggle);
  expect(ui.alert()).toContain("IPC unavailable");
  await ui.click(toggle);
  expect(setExternalAccess).toHaveBeenLastCalledWith(true);
  expect(ui.host.textContent).toContain("Connected or approved local agents");
  await ui.click("Revoke Studio");
  expect(ui.alert()).toContain("Could not revoke Studio: Read only");
  await ui.click("Revoke Studio");
  expect(revokeExternalClient).toHaveBeenCalledWith("client:studio");
  expect(ui.host.textContent).not.toContain("Studio");
  expect(ui.host.textContent).toContain("No external clients approved yet.");
  await ui.click("Let Codex use Cutfac from its own chat");
  expect(ui.host.textContent).toContain("Connected through Cutfac");
});

test("approval retries the same client on failure and advances the queue after each decision", async () => {
  const { ExternalAccessApproval } =
    await import("../web/src/components/external-access-approval.tsx");

  const onApprovalRequests = mock<Headless["onApprovalRequests"]>(() => () => {});

  const respondApproval = mock<Headless["respondApproval"]>()
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValue(undefined);

  await using ui = await mount({ onApprovalRequests, respondApproval });
  await ui.render(createElement(ExternalAccessApproval));
  const update = onApprovalRequests.mock.calls[0]![0];
  await act(() =>
    update([
      { ...request, version: "2" },
      { id: "b", clientKey: "client:local", label: "Local", operation: "show" },
    ]),
  );
  expect(ui.host.textContent).toContain("Studio (2)");
  expect(ui.host.textContent).toContain("+1 more");
  await ui.click("Allow");
  expect(ui.alert()).toContain("Unavailable");
  await ui.click("Allow");
  expect(respondApproval).toHaveBeenLastCalledWith({ id: "a", allow: true });
  expect(ui.host.textContent).toContain("Local wants to connect");
  expect(ui.alert()).toBeUndefined();
  await ui.click("Don't allow");
  expect(respondApproval).toHaveBeenLastCalledWith({ id: "b", allow: false });
  expect(ui.host.textContent).toBe("");
});

const preset = {
  path: "/My Home/.claude/settings.json",
  rule: "mcp__cutfac-dev",
  enabled: false,
} as const;

test("Claude permissions preview is selectable before opting in and still removable without Claude", async () => {
  const { ClaudeAllowPresetCard } = await import("../web/src/components/claude-allow-preset.tsx");

  const setClaudeAllowPreset = mock<NonNullable<Headless["setClaudeAllowPreset"]>>()
    .mockResolvedValueOnce({ ...preset, enabled: true })
    .mockResolvedValueOnce(preset);

  await using ui = await mount({ claudeAllowPreset: async () => preset, setClaudeAllowPreset });

  const show = (claudeDetected: boolean) =>
    ui.render(createElement(ClaudeAllowPresetCard, { claudeDetected }));

  await show(false);
  expect(ui.host.textContent).toBe("");
  await show(true);

  for (const preview of [preset.path, preset.rule]) {
    const el = elements(ui.host).find((node) => node.textContent === preview);
    expect(el?.getAttribute("class")).toContain("select-text");
  }

  expect(setClaudeAllowPreset).not.toHaveBeenCalled();
  await ui.click("Allow automatically");
  expect(setClaudeAllowPreset).toHaveBeenLastCalledWith(true);
  await show(false);
  await ui.click("Remove");
  expect(setClaudeAllowPreset).toHaveBeenLastCalledWith(false);
  expect(ui.host.textContent).toBe("");
});

test("Claude permissions show write failures and block edits after a collision on refocus", async () => {
  const { ClaudeAllowPresetCard } = await import("../web/src/components/claude-allow-preset.tsx");
  const collision = "Claude settings.json is not valid JSON.";

  const claudeAllowPreset = mock<NonNullable<Headless["claudeAllowPreset"]>>()
    .mockResolvedValueOnce(preset)
    .mockResolvedValueOnce({ ...preset, collision });

  await using ui = await mount({
    claudeAllowPreset,
    setClaudeAllowPreset: async () => {
      throw new Error("Read only");
    },
  });

  await ui.render(createElement(ClaudeAllowPresetCard, { claudeDetected: true }));
  await ui.click("Allow automatically");
  expect(ui.alert()).toContain("Read only");
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(ui.alert()).toContain(collision);
  const button = elements(ui.host).find((node) => node.localName === "button");
  expect(button?.hasAttribute("disabled")).toBe(true);
});

test("presence normalizes aliases, clears stale activity and keeps per-client work in the tooltip", async () => {
  const { AgentPresence } = await import("../web/src/components/desktop-control.tsx");
  const onPresence = mock<Headless["onPresence"]>(() => () => {});
  await using ui = await mount({ onPresence });
  await ui.render(createElement(AgentPresence, { root: "/work" }));
  const update = onPresence.mock.calls[0]![0];

  const record = {
    root: "/work",
    agent: " Codex_CLI ",
    working: true,
    clientInfo: { name: "cli", version: "1" },
  };

  const active = { ...record, activity: "Importing media", itemId: "intro" };
  await act(() => update([active]));
  expect(ui.host.textContent).toBe("Codex · Importing media");
  await act(() => update([record]));
  expect(ui.host.textContent).toBe("Codex is working");
  await act(() => update([{ ...record, working: false }]));
  expect(ui.host.textContent).toBe("Codex connected");
  await act(() =>
    update([
      active,
      {
        ...record,
        agent: "unknown",
        clientInfo: { name: "claude-code", version: "2" },
        working: false,
      },
    ]),
  );
  expect(
    elements(ui.host)
      .find((el) => el.localName === "output")
      ?.getAttribute("title"),
  ).toBe("Codex · Importing media (intro)\nClaude Code connected");
});
