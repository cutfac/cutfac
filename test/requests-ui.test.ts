import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import { MAX_VARIANTS } from "../src/core/variantSchema.ts";
import type { Feedback } from "../web/src/api.ts";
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
  requestNumber,
  runOffer,
  versionInUse,
  versionsMedia,
  versionsOf,
  waitingLine,
} from "../web/src/lib/requests.ts";
import { NO_RUN, reduceRun, runView, type RunView } from "../web/src/lib/run.ts";
import { at, itemWith, live, request, saved } from "./boardRequests.ts";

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

  test("names each request by the number the chat gives it, whatever order they are stored in", () => {
    const item = itemWith([request("c", 3), request("a", 1), request("b", 2)]);

    expect(requestNumber(item, "a")).toBe(1);
    expect(requestNumber(item, "b")).toBe(2);
    expect(requestNumber(item, "c")).toBe(3);
    expect(requestNumber(item, "missing")).toBeUndefined();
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

  test("counts an after revision saved for a composition request", () => {
    const feedback = request("a", 1, {
      context: {
        revision: "film-revision",
        beforeRevision: "film-revision",
        before: "history/compositions/revisions/film-revision.json",
        afterRevision: "after-revision",
      },
    });

    expect(hasResult(itemWith([feedback]), feedback, false)).toBe(true);
  });

  test("an exported composition does not make an open request look edited", () => {
    const revision = "film-revision";

    const queued = request("bb24a914", 1, {
      context: {
        revision,
        beforeRevision: revision,
        before: `history/compositions/revisions/${revision}.json`,
      },
      variants: { wanted: 3, saved: [] },
      baseline: at(1),
    });

    const exported = itemWith([queued], {
      // Exporting the film rewrote its output MP4 after the request.
      media: [{ name: "clip.mp4", kind: "video", size: 1, mtime: Date.parse(at(6)) }],
      history: {
        cursor: 0,
        entries: [],
        heads: {},
        versions: [
          {
            id: "original",
            media: "clip.mp4",
            file: "history/original.json",
            revision,
            at: at(0),
            size: 1,
            cause: "original",
          },
          {
            id: "mine",
            media: "clip.mp4",
            file: "history/mine.json",
            at: at(2),
            size: 1,
            cause: "edit",
            revision: "board-revision",
          },
          {
            id: "other",
            media: "clip.mp4",
            file: "history/other.json",
            at: at(3),
            size: 1,
            cause: "edit",
            feedbackId: "older",
            revision: "other-revision",
          },
        ],
      },
    });

    expect(hasResult(exported, queued, false)).toBe(false);
  });

  test("an agent's new film revision recorded for a composition request is its result", () => {
    const revision = "film-revision";

    const asked = request("bb24a914", 1, {
      context: {
        revision,
        beforeRevision: revision,
        before: `history/compositions/revisions/${revision}.json`,
      },
      baseline: at(1),
    });

    const item = itemWith([asked], {
      // Only the agent's revision changed; the MP4 is not newer than the request.
      media: [{ name: "clip.mp4", kind: "video", size: 1, mtime: Date.parse(at(0)) }],
      history: {
        cursor: 0,
        entries: [],
        heads: {},
        versions: [
          {
            id: "after",
            media: "clip.mp4",
            file: "history/compositions/revisions/after-revision.json",
            revision: "after-revision",
            at: at(2),
            size: 1,
            cause: "edit",
            feedbackId: asked.id,
          },
        ],
      },
    });

    expect(hasResult(item, asked, false)).toBe(true);
  });

  test("a file-based request still counts the media written after it", () => {
    const edited = request("file", 1, {
      context: { before: "edits/file/before.mp4" },
      baseline: at(1),
    });

    const item = itemWith([edited], {
      media: [{ name: "clip.mp4", kind: "video", size: 1, mtime: Date.parse(at(6)) }],
    });

    expect(hasResult(item, edited, false)).toBe(true);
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
  const idle: Pick<RunView, "status" | "running"> = { status: Option.none(), running: false };
  const done: Pick<RunView, "status" | "running"> = { status: Option.some("done"), running: false };
  const open = request("a", 1);
  const closed = request("c", 2, { status: "resolved" });
  const produce = request("p", 3, { creative: { kind: "produce" } });
  const noHistory = itemWith([]).history;

  const film = itemWith([], {
    history: {
      cursor: 0,
      entries: [],
      heads: {},
      versions: [
        {
          id: "v1",
          media: "clip.mp4",
          file: "history/v1.mp4",
          at: at(3),
          size: 1,
          cause: "edit",
          feedbackId: produce.id,
        },
      ],
    },
  }).history;

  test("offers to send a request nothing ran yet, and to run a halted one again", () => {
    expect(runOffer(open, idle, false, false, noHistory, false)).toEqual(Option.some("send"));
    expect(
      runOffer(
        open,
        { status: Option.some("failed"), running: false },
        false,
        false,
        noHistory,
        false,
      ),
    ).toEqual(Option.some("retry"));
    expect(
      runOffer(
        open,
        { status: Option.some("stopped"), running: false },
        false,
        false,
        noHistory,
        false,
      ),
    ).toEqual(Option.some("retry"));
  });

  test("offers nothing while it runs, after it finished, or once it is closed", () => {
    expect(
      runOffer(
        open,
        { status: Option.some("running"), running: true },
        false,
        false,
        noHistory,
        false,
      ),
    ).toEqual(Option.none());
    expect(runOffer(open, done, false, false, noHistory, false)).toEqual(Option.none());
    expect(runOffer(closed, idle, false, false, noHistory, false)).toEqual(Option.none());
  });

  test("offers to finish a production whose film is already saved instead of running it again", () => {
    // A first production has no context, so hasResult is false even though its film was saved.
    expect(hasResult(itemWith([produce], { history: film }), produce, false)).toBe(false);
    expect(runOffer(produce, done, false, false, film, false)).toEqual(Option.some("finish"));
    expect(runOffer(produce, done, false, false, noHistory, false)).toEqual(Option.some("retry"));
  });

  test("offers no retry or finish while another run is live, a request waits, or a send is on its way", () => {
    expect(runOffer(produce, done, false, false, film, true)).toEqual(Option.none());
    expect(runOffer(produce, done, false, false, noHistory, true)).toEqual(Option.none());
    expect(
      runOffer(
        open,
        { status: Option.some("failed"), running: false },
        false,
        false,
        noHistory,
        true,
      ),
    ).toEqual(Option.none());
  });

  test("offers an open production request again when its finished run saved no result and asked nothing", () => {
    expect(runOffer(produce, done, false, true, noHistory, false)).toEqual(Option.none());
    expect(runOffer(produce, done, true, false, noHistory, false)).toEqual(Option.none());
    expect(runOffer(produce, { ...done, running: true }, false, false, noHistory, false)).toEqual(
      Option.none(),
    );
    expect(
      runOffer({ ...produce, status: "resolved" }, done, false, false, noHistory, false),
    ).toEqual(Option.none());
    expect(
      runOffer({ ...produce, decision: "approved" }, done, false, false, noHistory, false),
    ).toEqual(Option.none());
  });

  test("offers nothing once a result came in, from the user's own agent too", () => {
    expect(runOffer(open, idle, true, false, noHistory, false)).toEqual(Option.none());
    expect(
      runOffer(
        open,
        { status: Option.some("failed"), running: false },
        true,
        false,
        noHistory,
        false,
      ),
    ).toEqual(Option.none());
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
