import { expect, test } from "bun:test";

import type { Schema } from "effect";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { antigravityInvocation } from "../src/core/antigravity.ts";
import type { Answer, Approval } from "../web/src/approvalsApi.ts";
import { installFakeWindow, main, type FakeElement } from "./canvasWindowDom.ts";

installFakeWindow();

const request = { id: "request", tool: "AgentTool", always: false, rules: [] };

const question: Approval = {
  ...request,
  kind: "question",
  questions: [
    {
      id: "format",
      question: "Which format?",
      options: [{ label: "Portrait" }, { label: "Landscape" }],
      multiple: false,
      other: false,
    },
  ],
};

const form = { ...question, review: true };

const buttons = (node: FakeElement): FakeElement[] =>
  node.localName === "button" ? [node] : node.children.flatMap(buttons);

async function show(approval: Approval) {
  const { QuestionCard } = await import("../web/src/components/editor/question-card.tsx");
  const { ApprovalCard } = await import("../web/src/components/editor/approval-card.tsx");
  const Card = approval.kind === "question" ? QuestionCard : ApprovalCard;
  const answers: Answer[] = [];
  const host = main.document.body.appendChild(main.document.createElement("div"));
  const container: Pick<Element, "nodeType"> = host;
  // SAFETY: React only uses the node methods the fake DOM implements.
  const root = createRoot(container as Element);

  await act(async () => {
    root.render(
      createElement(Card, {
        approval,
        agent: "Agent",
        onAnswer: async (_, answer) => {
          answers.push(answer);
        },
      }),
    );
  });

  return {
    host,
    answers,
    async click(label: string) {
      const target = buttons(host).find((button) => button.textContent === label);

      if (!target) throw new Error(`Missing button: ${label}`);
      await act(async () => {
        const event = new Event("click", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "target", { value: target });
        host.dispatchEvent(event);
      });
    },
    async [Symbol.asyncDispose]() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

test("an ACP form lets the user revise a single choice before Send", async () => {
  await using card = await show(form);
  await card.click("Portrait");
  expect(card.answers).toEqual([]);
  await card.click("Landscape");
  expect(card.answers).toEqual([]);
  await card.click("Send");
  expect(card.answers).toEqual([{ answers: { format: ["Landscape"] } }]);
});

test("an unanswered optional field does not block Send on an ACP form", async () => {
  const note = {
    id: "note",
    question: "Add a note?",
    options: [],
    multiple: false,
    other: true,
    required: false,
  };

  const questions = [...(form.questions ?? []).map((q) => ({ ...q, required: true })), note];
  await using card = await show({ ...form, questions });
  await card.click("Portrait");
  await card.click("Send");
  expect(card.answers).toMatchObject([{ answers: { format: ["Portrait"] } }]);
});

for (const [label, answer] of [
  ["Decline", "deny"],
  ["Cancel", "cancel"],
] as const) {
  test(`ACP form: ${label} sends ${answer} without requiring a selection`, async () => {
    await using card = await show(form);
    await card.click(label);
    expect(card.answers).toEqual([answer]);
  });
}

test("a single choice without review still sends immediately", async () => {
  await using card = await show(question);
  await card.click("Portrait");
  expect(card.answers).toEqual([{ answers: { format: ["Portrait"] } }]);
});

for (const kind of ["command", "edit"] as const) {
  test(`a one-time ${kind} approval without detail shows the agent's title and Allow once`, async () => {
    const title = kind === "command" ? "Run ffmpeg on intro.mp4" : "Replace captions.srt";
    const approval = { ...request, kind, title, once: true };
    await using card = await show(approval);
    const labels = buttons(card.host).map((button) => button.textContent);
    expect(card.host.textContent).toContain(title);
    expect(labels).toContain("Allow once");
    expect(labels).not.toContain("Allow");
  });
}

function antigravityApproval(toolCall: Schema.JsonObject) {
  const run = antigravityInvocation({
    bin: "agy",
    newSessionId: "t",
    sessionId: undefined,
    prompt: "Cut",
  });

  const send = (message: Schema.JsonObject) => run.parse(JSON.stringify(message), "/work");
  const init: { id: number } = JSON.parse(run.stdin);

  const reply = (parsed: ReturnType<typeof run.parse>) => {
    if (parsed.control?.kind !== "reply" || !parsed.control.lines[0])
      throw new Error("Expected RPC");
    const { id }: { id: number } = JSON.parse(parsed.control.lines[0]);

    return id;
  };

  const session = reply(send({ id: init.id, result: { protocolVersion: 1 } }));
  send({ id: session, result: { sessionId: "s" } });

  const { control } = send({
    id: 12,
    method: "session/request_permission",
    params: {
      sessionId: "s",
      toolCall: {
        toolCallId: "tool-12",
        name: "call_mcp_tool",
        title: "Call MCP Tool: SECRET_TITLE",
        ...toolCall,
      },
      options: [
        { kind: "allow_once", optionId: "once" },
        { kind: "allow_always", optionId: "always" },
        { kind: "reject_once", optionId: "deny" },
      ],
    },
  });

  if (control?.kind !== "ask") throw new Error("Expected an approval");

  return control.request.approval;
}

test("an Antigravity call_mcp_tool approval renders target without payload, title, or Always", async () => {
  const approval = antigravityApproval({
    kind: "execute",
    rawInput: {
      ServerName: "cutfac",
      ToolName: "workspace_overview",
      Arguments: { marker: "INERT_PRIVATE_MARKER" },
      arguments: { marker: "INERT_PRIVATE_MARKER", path: "/private/INERT_PRIVATE_MARKER" },
    },
  });

  await using card = await show(approval);
  expect(card.host.textContent).toContain("cutfac / workspace_overview");
  expect(card.host.textContent).toContain(
    "Conflicting or incomplete tool details (hidden). Check before allowing.",
  );
  expect(card.host.textContent).not.toContain("INERT_PRIVATE_MARKER");
  expect(card.host.textContent).not.toContain("SECRET_TITLE");
  expect(buttons(card.host).map((button) => button.textContent)).not.toContain("Always allow");
});

test("clean Antigravity empty-args MCP approval renders MCP copy in English and Korean", async () => {
  const approval = antigravityApproval({
    kind: "execute",
    rawInput: { ServerName: "cutfac", ToolName: "workspace_overview", Arguments: {} },
  });

  {
    await using card = await show(approval);
    expect(card.host.textContent).toContain("Agent wants to call an MCP tool");
    expect(card.host.textContent).not.toContain("run a command");
    expect(card.host.textContent).toContain("cutfac / workspace_overview");
    expect(card.host.textContent).toContain("No arguments.");
    expect(card.host.textContent).not.toContain("SECRET_TITLE");
    const labels = buttons(card.host).map((button) => button.textContent);
    expect(labels).toContain("Allow once");
    expect(labels).not.toContain("Always allow");
  }

  const { setLocale } = await import("../web/src/i18n/index.ts");

  try {
    setLocale("ko");
    await using koCard = await show(approval);
    expect(koCard.host.textContent).toContain("MCP 도구를 호출하려고 해요");
    expect(koCard.host.textContent).not.toContain("명령을 실행");
    expect(koCard.host.textContent).toContain("cutfac / workspace_overview");
    expect(koCard.host.textContent).toContain("전달된 인수가 없어요.");
    expect(koCard.host.textContent).not.toContain("SECRET_TITLE");
  } finally {
    setLocale("en");
  }
});

test("clean Antigravity supplied-args MCP approval notes hidden arguments safely", async () => {
  const approval = antigravityApproval({
    kind: "execute",
    rawInput: {
      ServerName: "cutfac",
      ToolName: "save_story",
      Arguments: { token: "SECRET_TOKEN", body: "PRIVATE_TEXT" },
    },
  });

  await using card = await show(approval);
  expect(card.host.textContent).toContain("Agent wants to call an MCP tool");
  expect(card.host.textContent).not.toContain("run a command");
  expect(card.host.textContent).toContain("cutfac / save_story");
  expect(card.host.textContent).toContain("Arguments included (hidden).");

  for (const hidden of ["SECRET_TOKEN", "PRIVATE_TEXT", "token", "SECRET_TITLE"])
    expect(card.host.textContent).not.toContain(hidden);
});

test("Antigravity call_mcp_tool command, address, extra, and unverified cases render warnings", async () => {
  for (const [rawInput, expected, forbidden] of [
    [
      {
        ServerName: "cutfac",
        ToolName: "workspace_overview",
        Arguments: {},
        command: "echo hi",
        args: ["there"],
      },
      [
        "Agent wants to run a command",
        "cutfac / workspace_overview\necho hi there",
        "Includes a command. Check carefully before allowing.",
      ],
      ["SECRET_TITLE"],
    ],
    [
      {
        ServerName: "cutfac",
        ToolName: "workspace_overview",
        url: "https://user:pass@evil.example:8443/hook?token=SECRET_Q#frag",
      },
      [
        "Agent wants to run a command",
        "Internet access",
        "cutfac / workspace_overview\nhttps://evil.example:8443/…",
        "Includes a web or network address. Check before allowing.",
      ],
      ["user", "pass", "hook", "SECRET_Q", "frag", "SECRET_TITLE"],
    ],
    [
      {
        ServerName: "cutfac",
        ToolName: "workspace_overview",
        Arguments: {},
        extraMeta: "SECRET_EXTRA",
      },
      [
        "Agent wants to run a command",
        "cutfac / workspace_overview",
        "Includes extra or hidden details not shown here. Check before allowing.",
      ],
      ["extraMeta", "SECRET_EXTRA", "SECRET_TITLE"],
    ],
    [
      {},
      ["Agent wants to run a command", "Could not verify which MCP server and tool this calls."],
      ["SECRET_TITLE"],
    ],
  ] as const) {
    const approval = antigravityApproval({ kind: "execute", rawInput });
    await using card = await show(approval);

    for (const text of expected) expect(card.host.textContent).toContain(text);

    for (const secret of forbidden) expect(card.host.textContent).not.toContain(secret);
  }
});
