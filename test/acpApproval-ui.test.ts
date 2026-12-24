import { expect, test } from "bun:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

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
