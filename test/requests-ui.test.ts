import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import { MAX_VARIANTS } from "../src/core/schema.ts";
import type { AgentRun, EditReceipt, Feedback, ItemDetail } from "../web/src/api.ts";
import type { Approval, Question } from "../web/src/approvalsApi.ts";
import { chatSelection } from "../web/src/lib/models.ts";
import {
  asksUser,
  chatPrompt,
  hasResult,
  inOrder,
  linePaused,
  MAX_VARIANTS as BOARD_MAX_VARIANTS,
  ORIGINAL,
  pinsOn,
  runOffer,
  versionInUse,
  versionsMedia,
  versionsOf,
  waitingLine,
} from "../web/src/lib/requests.ts";
import {
  liveFor,
  NO_RUN,
  reduceRun,
  runView,
  sendingRun,
  sentRun,
  type LiveRun,
} from "../web/src/lib/run.ts";

const at = (second: number) => new Date(Date.UTC(2026, 9, 14, 0, 0, second)).toISOString();

const request = (id: string, second: number, extra: Partial<Feedback> = {}): Feedback => ({
  id,
  at: at(second),
  author: "user",
  body: `request ${id}`,
  media: "clip.mp4",
  status: "open",
  ...extra,
});

const saved = (status: AgentRun["status"]): AgentRun => ({
  agent: "claude",
  status,
  startedAt: at(0),
});

function itemWith(feedback: Feedback[], extra: Partial<ItemDetail> = {}): ItemDetail {
  return {
    id: "item",
    dir: "items/item",
    running: false,
    media: [{ name: "clip.mp4", kind: "video", size: 1, mtime: Date.parse(at(0)) }],
    docs: {},
    doc: {
      title: "Item",
      status: "drafting",
      sources: [],
      sessions: {},
      feedback,
    },
    history: { cursor: 0, entries: [], versions: [], heads: {} },
    references: [],
    updatedAt: 0,
    ...extra,
  };
}

const live = (subject: string, status: LiveRun["status"]): LiveRun => ({
  ...NO_RUN,
  subject,
  agent: "claude",
  status,
});

describe("the next message in a chat", () => {
  const defaults = {
    claude: { model: "opus" },
    codex: { model: "gpt-b" },
    opencode: {},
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

describe("the request line", () => {
  test("numbers requests in the order they were made and lines up the open waiting ones", () => {
    const item = itemWith([
      request("c", 3, { waiting: "claude" }),
      request("a", 1),
      request("d", 4, { waiting: "codex", status: "resolved" }),
      request("b", 2, { waiting: "claude" }),
    ]);

    const requests = inOrder(item);

    expect(requests.map((feedback) => feedback.id)).toEqual(["a", "b", "c", "d"]);
    expect(waitingLine(requests).map((feedback) => feedback.id)).toEqual(["b", "c"]);
  });

  test("is paused only when requests wait and nothing is about to take them", () => {
    const waiting = itemWith([request("a", 1), request("b", 2, { waiting: "claude" })]);

    expect(linePaused(itemWith([request("a", 1)]), NO_RUN)).toBe(false);
    expect(linePaused({ ...waiting, running: true }, NO_RUN)).toBe(false);
    expect(linePaused(waiting, live("a", "running"))).toBe(false);
    // The run before finished its work: the next one is about to start.
    expect(linePaused(waiting, live("a", "done"))).toBe(false);
    expect(linePaused(waiting, live("a", "failed"))).toBe(true);
    expect(linePaused(waiting, live("a", "stopped"))).toBe(true);
    // After a restart nothing streams, so nothing will pick the line up on its own.
    expect(linePaused(waiting, NO_RUN)).toBe(true);
  });
});

describe("hasResult", () => {
  const before = { before: "edits/a/before.mp4" };

  test("needs a run that began and no decision yet", () => {
    const changed = { media: [{ name: "clip.mp4", kind: "video" as const, size: 1, mtime: 9e15 }] };

    expect(hasResult(itemWith([], changed), request("a", 1), false)).toBe(false);
    expect(hasResult(itemWith([], changed), request("a", 1, { context: before }), true)).toBe(
      false,
    );
    expect(
      hasResult(
        itemWith([], changed),
        request("a", 1, { context: before, decision: "approved" }),
        false,
      ),
    ).toBe(false);
    expect(hasResult(itemWith([], changed), request("a", 1, { context: before }), false)).toBe(
      true,
    );
  });

  test("counts a saved result even when the media did not change", () => {
    const feedback = request("a", 1, { context: { ...before, after: "edits/a/after.mp4" } });

    expect(hasResult(itemWith([]), feedback, false)).toBe(true);
  });

  test("a later restore cannot turn a discussion or a completed reference download into an edit", () => {
    const discussion = request("a", 1, {
      context: before,
      run: { ...saved("done"), finishedAt: at(2), reply: "The opening is faster." },
    });

    const download = request("b", 2, {
      context: { before: "edits/b/before.mp4" },
      status: "resolved",
      resolvedAt: at(3),
      resolution: "Saved the reference",
    });

    const item = itemWith([discussion, download], {
      media: [{ name: "clip.mp4", kind: "video", size: 1, mtime: Date.parse(at(4)) }],
    });

    expect(hasResult(item, discussion, false)).toBe(false);
    expect(hasResult(item, download, false)).toBe(false);
  });

  test("counts a request that waited from when its turn came", () => {
    const item = itemWith([], {
      media: [{ name: "clip.mp4", kind: "video", size: 1, mtime: Date.parse(at(5)) }],
    });

    // Written after the request was made, but by the run before it.
    expect(hasResult(item, request("b", 2, { context: before, baseline: at(6) }), false)).toBe(
      false,
    );
    expect(hasResult(item, request("b", 2, { context: before, baseline: at(4) }), false)).toBe(
      true,
    );
  });

  test("counts versions saved to compare until the user picks one", () => {
    const version = { id: "v1", label: "Big captions", file: "edits/a/variants/v1.mp4", at: at(3) };
    const variants = { wanted: 2, media: "clip.mp4", saved: [version] };
    const open = request("a", 1, { context: before, variants });
    const picked = { ...open, decision: "approved" as const };

    expect(versionsOf(open)).toEqual([version]);
    expect(hasResult(itemWith([]), open, false)).toBe(true);
    expect(hasResult(itemWith([]), open, true)).toBe(false);
    expect(versionsOf(picked)).toEqual([]);
    expect(hasResult(itemWith([]), picked, false)).toBe(false);
  });

  test("marks the version the media shows: none before a pick, then the kept one or the original", () => {
    const one = { id: "v1", label: "Big captions", file: "edits/a/variants/v1.mp4", at: at(3) };
    const two = { id: "v2", label: "Fast cuts", file: "edits/a/variants/v2.mp4", at: at(4) };
    const variants = { media: "clip.mp4", saved: [one, two], picked: "Fast cuts" };
    const open = request("a", 1, { variants: { media: "clip.mp4", saved: [one, two] } });

    expect(versionInUse(open)).toEqual(Option.none());
    expect(versionInUse({ ...open, variants, decision: "approved" })).toEqual(Option.some("v2"));
    expect(versionInUse({ ...open, variants, decision: "restored" })).toEqual(
      Option.some(ORIGINAL),
    );
  });

  test("shows the versions of the media they were saved from", () => {
    const variants = { media: "cover.png", saved: [] };

    expect(versionsMedia(request("a", 1, { variants }))).toEqual(Option.some("cover.png"));
    expect(versionsMedia(request("b", 1))).toEqual(Option.some("clip.mp4"));
  });

  test("offers as many versions as the server holds", () => {
    expect(BOARD_MAX_VARIANTS).toBe(MAX_VARIANTS);
  });
});

describe("asksUser", () => {
  const done = runView(saved("done"), Option.none(), false);

  test("a final summary after an answer clears the waiting hint unless the agent asks again", () => {
    const answered = request("a", 1, {
      followUps: [{ id: "note", at: at(2), body: "둘 다 만들어 봐" }],
    });

    const waits = (reply: string) =>
      asksUser(itemWith([answered]), answered, { ...done, reply: Option.some(reply) });

    expect(waits("두 버전의 차이를 정리했어요.")).toBe(false);
    expect(waits("첫 번째 버전으로 할까요？")).toBe(true);
    expect(waits("```question\n길이를 선택하세요\n- 15초\n- 30초\n```")).toBe(true);
  });

  test("is a finished run whose open request has no result to look at", () => {
    const asked = request("a", 1, { run: saved("done") });

    expect(asksUser(itemWith([asked]), asked, done)).toBe(true);
    expect(asksUser(itemWith([asked]), asked, { ...done, running: true })).toBe(false);
    expect(asksUser(itemWith([asked]), asked, { ...done, status: Option.some("failed") })).toBe(
      false,
    );
    expect(asksUser(itemWith([asked]), { ...asked, status: "resolved" }, done)).toBe(false);

    const changed = { media: [{ name: "clip.mp4", kind: "video" as const, size: 1, mtime: 9e15 }] };
    const edited = { ...asked, context: { before: "edits/a/before.mp4" } };

    expect(asksUser(itemWith([edited], changed), edited, done)).toBe(false);
  });
});

describe("runOffer", () => {
  const idle = { status: Option.none(), running: false };

  test("offers to send a request nothing ran yet, and to run a halted one again", () => {
    expect(runOffer(true, idle, false)).toEqual(Option.some("send"));
    expect(runOffer(true, { status: Option.some("failed"), running: false }, false)).toEqual(
      Option.some("retry"),
    );
    expect(runOffer(true, { status: Option.some("stopped"), running: false }, false)).toEqual(
      Option.some("retry"),
    );
  });

  test("offers nothing while it runs, after it finished, or once it is closed", () => {
    expect(runOffer(true, { status: Option.some("running"), running: true }, false)).toEqual(
      Option.none(),
    );
    expect(runOffer(true, { status: Option.some("done"), running: false }, false)).toEqual(
      Option.none(),
    );
    expect(runOffer(false, idle, false)).toEqual(Option.none());
  });

  test("offers nothing once a result came in, from the user's own agent too", () => {
    expect(runOffer(true, idle, true)).toEqual(Option.none());
    expect(runOffer(true, { status: Option.some("failed"), running: false }, true)).toEqual(
      Option.none(),
    );
  });
});

describe("pinsOn", () => {
  test("pins the requests in play on the shown media with their chat numbers", () => {
    const item = itemWith([
      request("done", 1, { status: "resolved", run: saved("done") }),
      request("working", 2, { run: saved("running"), context: { before: "x" } }),
      request("other", 3, { media: "cover.png", waiting: "claude" }),
      request("waiting", 4, { waiting: "claude" }),
      request("failed", 5, { run: saved("failed") }),
      request("review", 6, { run: saved("done"), context: { before: "x", after: "y" } }),
      request("kept", 7, { run: saved("done"), decision: "approved", context: { before: "x" } }),
      request("unsent", 8),
    ]);

    const pins = pinsOn(item, "clip.mp4", live("working", "running"));

    expect(pins.map(({ feedback, number, state }) => [feedback.id, number, state])).toEqual([
      ["working", 2, "working"],
      ["waiting", 4, "waiting"],
      ["failed", 5, "halted"],
      ["review", 6, "review"],
    ]);
    expect(pinsOn(item, "cover.png", NO_RUN).map((pin) => pin.number)).toEqual([3]);
  });

  test("shows a run cut off by a restart as halted", () => {
    const item = itemWith([request("a", 1, { run: saved("running") })]);

    expect(pinsOn(item, "clip.mp4", NO_RUN).map((pin) => pin.state)).toEqual(["halted"]);
    expect(pinsOn({ ...item, running: true }, "clip.mp4", NO_RUN).map((pin) => pin.state)).toEqual([
      "working",
    ]);
  });
});

const receipt = (feedback: Feedback, sent: EditReceipt["sent"] = "claude"): EditReceipt => ({
  item: itemWith([feedback], { running: true }),
  feedbackId: feedback.id,
  sent,
  warnings: [],
  prompt: "",
});

describe("sent request", () => {
  const picked = { model: "opus", effort: "max" };

  test("shows as working before the stream reports it", () => {
    expect(sentRun(NO_RUN, receipt(request("f1", 1)), picked)).toEqual({
      ...NO_RUN,
      subject: "f1",
      agent: "claude",
      model: "opus",
      effort: "max",
      status: "running",
    });
  });

  test("keeps what the stream already reported", () => {
    const streamed: LiveRun = {
      ...live("f1", "running"),
      steps: [{ kind: "text", text: "On it." }],
    };

    expect(sentRun(streamed, receipt(request("f1", 1)), picked)).toBe(streamed);
  });

  test("starts nothing when lined up or sent to no agent", () => {
    const earlier = live("f0", "running");

    expect(sentRun(earlier, receipt(request("f1", 1, { waiting: "claude" })), picked)).toBe(
      earlier,
    );
    expect(sentRun(NO_RUN, receipt(request("f1", 1), "queue"), picked)).toBe(NO_RUN);
  });
});

describe("request on its way", () => {
  const input = { body: "Shorter", agent: "claude", model: "opus" } as const;
  const old = request("f0", 0, { run: saved("done") });

  test("shows the new request as working until the server answers", () => {
    const sending = sendingRun(NO_RUN, itemWith([old]), input);
    const fresh = request("f1", 1);

    expect(liveFor(sending, fresh)).toEqual(
      Option.some({
        ...NO_RUN,
        subject: "f1",
        agent: "claude",
        model: "opus",
        effort: undefined,
        status: "running",
      }),
    );
    // The requests that were there before the send stay as they were.
    expect(liveFor(sending, old)).toEqual(Option.none());
    expect(liveFor(sending, request("f1", 1, { waiting: "claude" }))).toEqual(Option.none());

    const answered = sentRun(sending, receipt(fresh), input);

    expect(answered.sending).toBeUndefined();
    expect(Option.map(liveFor(answered, fresh), (run) => run.status)).toEqual(
      Option.some("running"),
    );
  });

  test("marks nothing for no agent or behind a run going now", () => {
    const busy = live("f0", "running");

    expect(sendingRun(NO_RUN, itemWith([old]), { ...input, agent: "queue" })).toBe(NO_RUN);
    expect(sendingRun(busy, itemWith([old]), input)).toBe(busy);
    expect(sendingRun(NO_RUN, itemWith([old], { running: true }), input)).toBe(NO_RUN);
  });

  test("forgets the send when the request lines up instead", () => {
    const sending = sendingRun(NO_RUN, itemWith([old]), input);
    const lined = sentRun(sending, receipt(request("f1", 1, { waiting: "claude" })), input);

    expect(lined).toEqual(NO_RUN);
  });
});
