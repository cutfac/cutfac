import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { Feedback } from "../web/src/api.ts";
import type { Approval, Question } from "../web/src/approvalsApi.ts";
import { chatSelection } from "../web/src/lib/models.ts";
import { chatPrompt } from "../web/src/lib/requests.ts";
import { NO_RUN, reduceRun } from "../web/src/lib/run.ts";
import { at, itemWith, live, request, saved } from "./boardRequests.ts";

describe("the next message in a chat", () => {
  const defaults = {
    claude: { model: "opus" },
    codex: { model: "gpt-b" },
    opencode: {},
    antigravity: {},
    queue: {},
  };

  const first = { agent: "codex", model: "gpt-a", effort: "high" } as const;
  const previous = request("first", 1, { run: { ...saved("done"), ...first } });

  test("keeps the first send's model when the run ends before its saved result arrives", () => {
    const run = { ...live("first", "done"), ...first };

    const { agent, picks } = chatSelection(undefined, "claude", defaults, run, [
      request("first", 1),
    ]);

    expect({ agent, ...picks[agent] }).toEqual(first);
  });

  test("reopening a chat restores its last run even after a different model was used elsewhere", () => {
    const history = [
      request("first", 1, { run: { ...saved("done"), ...first, startedAt: at(3) } }),
      request("second", 2, { run: { ...saved("stopped"), model: "opus", startedAt: at(2) } }),
      request("comment", 4),
    ];

    const { agent, picks } = chatSelection(undefined, "claude", defaults, NO_RUN, history);

    expect({ agent, ...picks[agent] }).toEqual(first);

    const changed = chatSelection("codex", "claude", defaults, NO_RUN, history);

    expect(changed.picks[changed.agent]).toEqual({ model: "gpt-b" });
  });

  test("a newer queued model wins over the running model", () => {
    const run = { ...live("first", "running"), ...first };
    const next = request("second", 2, { waiting: "claude", model: "sonnet", effort: "low" });
    const { agent, picks } = chatSelection(undefined, "claude", defaults, run, [previous, next]);

    expect({ agent, ...picks[agent] }).toEqual({ agent: "claude", model: "sonnet", effort: "low" });
  });
});

const hint = (entries: Feedback[], run = NO_RUN, media = "clip.mp4") =>
  Option.getOrUndefined(
    chatPrompt(itemWith(entries), run, true, media, "What do you recommend?").suggestion,
  )?.text;

const answerTo = (reply: string) => hint([request("q", 1, { run: { ...saved("done"), reply } })]);

describe("the suggested next message", () => {
  const reply = "1. 오늘도 라테 한 잔?\n\n1번을 추천해요.";

  const edited = request("intro", 1, {
    run: { ...saved("done"), reply, suggestion: "1번을 더 짧게 줄여 줘" },
  });

  test("uses the latest answer while it saves and when the chat reopens", () => {
    const latest = request("music", 2, { run: saved("running") });

    const done = reduceRun(live("music", "running"), {
      type: "done",
      reply: "Ready to dance?",
      suggestion: "Lower the volume",
    });

    expect(hint([latest, edited], done)).toBe("Lower the volume");
    expect(hint([edited])).toBe("1번을 더 짧게 줄여 줘");
    expect(hint([edited], NO_RUN, "other.mp4")).toBeUndefined();
    expect(hint([edited, request("queued", 2, { waiting: "codex" })])).toBeUndefined();
    expect(hint([edited], live("intro", "failed"))).toBeUndefined();
    expect(hint([edited], live("another", "running"))).toBeUndefined();
    expect(hint([{ ...edited, decision: "restored" }])).toBeUndefined();
    const retry = request("old", 0, { run: { ...saved("failed"), startedAt: at(3) } });
    expect(hint([retry, edited])).toBeUndefined();
  });

  test("uses an offered answer or asks for advice on a free-form question", () => {
    expect(answerTo("```question\n위치는?\n- 아래쪽\n- 위쪽\n```")).toBe("아래쪽");
    expect(answerTo("Which color?")).toBe("What do you recommend?");
    expect(answerTo("1. Latte?\n2. Morning coffee\n\nI prefer the first.")).toBeUndefined();
    expect(answerTo("I changed the color.")).toBeUndefined();
    expect(answerTo("```question\nWhere?\n- /feedback hello\n```")).toBeUndefined();
  });

  test("a live question offers one editable answer only for a single public choice", () => {
    const options = [{ label: "Soft" }];
    const question = { id: "tone", question: "Tone?", options, other: true, multiple: false };
    const approval: Approval = { id: "q", tool: "ask", kind: "question", always: false, rules: [] };
    const active = live("intro", "running");

    const ask = (questions: ReadonlyArray<Question>) =>
      hint([edited], { ...active, approvals: [{ ...approval, questions }] });

    expect(ask([question])).toBe("Soft");
    expect(ask([{ ...question, secret: true }])).toBeUndefined();
    expect(ask([{ ...question, multiple: true }])).toBeUndefined();
    expect(ask([question, { ...question, id: "music" }])).toBeUndefined();
  });
});
