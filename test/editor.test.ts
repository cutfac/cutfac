import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { AgentRun, Feedback, RunMessage } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import { ko } from "../web/src/i18n/ko.tsx";
import { replyMarkdown } from "../web/src/lib/replyBlocks.ts";
import { materialState } from "../web/src/lib/requests.ts";
import {
  closingReply,
  groupSteps,
  NO_RUN,
  reduceRun,
  reduceRunStream,
  runView,
  type LiveRun,
  type RunStep,
} from "../web/src/lib/run.ts";
import {
  describeTarget,
  enteredRange,
  NO_TARGET,
  targetOf,
  withEnd,
  outsideRange,
  withoutRange,
  withRange,
  withRegion,
  withStart,
} from "../web/src/lib/target.ts";

const BOX = { x: 0.1, y: 0.2, w: 0.3, h: 0.4, at: 4 };

const boxAt = (time: string) => `box at ${time}`;

describe("edit target", () => {
  test("a click lets go of the range only outside it", () => {
    const range = withRange(NO_TARGET, 2, 6);

    expect([1.9, 2, 4, 6, 6.1].map((at) => outsideRange(range, at))).toEqual([
      true,
      false,
      false,
      false,
      true,
    ]);
    expect(outsideRange(withRange(NO_TARGET, 3), 3.004)).toBe(false);
    expect(outsideRange(withRange(NO_TARGET, 3), 4)).toBe(true);
    expect(outsideRange(withRegion(NO_TARGET, BOX), 4)).toBe(false);
  });

  test("a range is ordered and rounded to a hundredth of a second", () => {
    expect(withRange(NO_TARGET, 5.044, 3.166)).toEqual({ start: 3.17, end: 5.04 });
    expect(withRange(NO_TARGET, 2.001, 2.004)).toEqual({ start: 2 });
    expect(withRange(NO_TARGET, -1, 1)).toEqual({ start: 0, end: 1 });
  });

  test("in keeps a later out point and drops an earlier one", () => {
    const range = withRange(NO_TARGET, 2, 6);

    expect(withStart(range, 3)).toEqual({ start: 3, end: 6 });
    expect(withStart(range, 7)).toEqual({ start: 7 });
  });

  test("out without an in point starts the range at 0:00, and swaps when before it", () => {
    expect(withEnd(NO_TARGET, 4)).toEqual({ start: 0, end: 4 });
    expect(withEnd({ start: 5 }, 2)).toEqual({ start: 2, end: 5 });
  });

  test("a time entered in minutes lands on the same frame as a drag, even at a fractional rate", () => {
    const fps = 30000 / 1001;
    const edit = enteredRange("1:02.030", "63", 70, fps);
    expect(Option.getOrThrow(edit)).toEqual({ start: 1859 / fps, end: 1888 / fps });
    expect(Option.isNone(enteredRange("12", "12.01", 70, fps))).toBeTrue();
    expect(Option.isNone(enteredRange("12", "1:13", 70, fps))).toBeTrue();
    expect(Option.isNone(enteredRange("1:67", "", 300, fps))).toBeTrue();
  });

  test("range and box change independently", () => {
    const boxed = withRegion(withRange(NO_TARGET, 1, 3), BOX);

    expect(boxed).toEqual({ start: 1, end: 3, region: BOX });
    expect(withRange(boxed, 5)).toEqual({ start: 5, region: BOX });
    expect(withoutRange(boxed)).toEqual({ region: BOX });
    expect(withRegion(boxed, undefined)).toEqual({ start: 1, end: 3 });
  });

  test("describes what a request points at", () => {
    expect(describeTarget({ start: 3.2, end: 5 }, boxAt)).toBe("0:03.2–0:05.0");
    expect(describeTarget({ start: 63 }, boxAt)).toBe("1:03.0");
    expect(describeTarget({ start: 1, end: 2, region: BOX }, boxAt)).toBe(
      "0:01.0–0:02.0 · box at 0:04.0",
    );
    expect(describeTarget(NO_TARGET, boxAt)).toBe("");
    expect(describeTarget({ start: 59 + 29 / 30, end: 60 }, boxAt)).toBe("0:59.967–1:00.0");
  });

  test("reads the target back from a saved request", () => {
    const feedback: Feedback = {
      id: "f1",
      at: "2026-10-12T00:00:00.000Z",
      author: "me",
      body: "Brighter",
      timecode: 1,
      end: 2,
      region: BOX,
      status: "open",
    };

    expect(targetOf(feedback)).toEqual({ start: 1, end: 2, region: BOX });
  });
});

const fold = (messages: ReadonlyArray<RunMessage>, from: LiveRun = NO_RUN) =>
  messages.reduce(reduceRun, from);

describe("run transcript", () => {
  test("collects steps and the reply", () => {
    const run = fold([
      { type: "run", subject: "f1" },
      { type: "start", subject: "f1", agent: "claude" },
      { type: "text", text: "Trimming the intro." },
      { type: "tool", name: "Bash", detail: "ffmpeg -i in.mp4" },
      { type: "done", reply: "Trimmed 0.4s." },
    ]);

    expect(run).toEqual({
      subject: "f1",
      agent: "claude",
      status: "done",
      steps: [
        { kind: "text", text: "Trimming the intro." },
        { kind: "tool", name: "Bash", detail: "ffmpeg -i in.mp4" },
      ],
      approvals: [],
      reply: "Trimmed 0.4s.",
    });
  });

  test("a reconnect replays the run instead of appending it twice", () => {
    const replay: ReadonlyArray<RunMessage> = [
      { type: "run", subject: "f1" },
      { type: "start", subject: "f1", agent: "codex" },
      { type: "text", text: "Working." },
    ];

    expect(fold(replay, fold(replay)).steps).toEqual([{ kind: "text", text: "Working." }]);
  });

  test("a stream open clears a remembered running run before a replay rebuilds it", () => {
    const remembered = { ...NO_RUN, subject: "f1", status: "running" as const };
    const opened = reduceRunStream(remembered, "open");

    expect(opened).toBe(NO_RUN);

    const replayed = [{ type: "run", subject: "f1" } as const].reduce(reduceRunStream, opened);

    expect(replayed).toMatchObject({ subject: "f1", status: "running", steps: [] });
  });

  test("a new run on the same stream starts over", () => {
    const first = fold([
      { type: "start", subject: "f1", agent: "claude" },
      { type: "error", error: "exit 1" },
    ]);

    expect(first.status).toBe("failed");
    expect(first.error).toBe("exit 1");

    const second = fold([{ type: "start", subject: "f2", agent: "claude" }], first);

    expect(second).toEqual({
      subject: "f2",
      agent: "claude",
      status: "running",
      steps: [],
      approvals: [],
    });
    expect(fold([{ type: "stopped" }], second).status).toBe("stopped");
  });

  test("keeps what the agent asks until it is settled or the run ends", () => {
    const ffmpeg = { id: "r1", tool: "Bash", detail: "ffmpeg", always: true, rules: [] };
    const curl = { id: "r2", tool: "Bash", detail: "curl", always: false, rules: [] };

    const asked = fold([
      { type: "start", subject: "f1", agent: "claude" },
      { type: "approval", ...ffmpeg },
      { type: "approval", ...curl },
    ]);

    expect(asked.approvals).toEqual([ffmpeg, curl]);
    expect(fold([{ type: "approval-settled", id: "r1" }], asked).approvals).toEqual([curl]);
    expect(fold([{ type: "stopped" }], asked).approvals).toEqual([]);
    expect(runView(undefined, Option.some(asked), true).approvals).toHaveLength(2);
    // A run that streamed its end waits on nothing, whatever it asked.
    expect(runView(undefined, Option.some({ ...asked, status: "done" }), true).approvals).toEqual(
      [],
    );
  });

  test("moves a reply the last text step already said out of the steps", () => {
    const tool = { kind: "tool", name: "Bash" } as const;

    const done = Option.some("Done.");

    expect(closingReply([tool, { kind: "text", text: "Done. " }, tool], done)).toEqual({
      steps: [tool, tool],
      reply: done,
    });
    expect(closingReply([{ kind: "text", text: "Looking." }], done)).toEqual({
      steps: [{ kind: "text", text: "Looking." }],
      reply: done,
    });
    expect(closingReply([tool], Option.some("  "))).toEqual({
      steps: [tool],
      reply: Option.none(),
    });
  });

  test("the import chat shows a reply only once when its bold delimiters moved", () => {
    const raw = "정리하면 **'두 창 모두 확인'**으로 갑니다.";
    const shown = replyMarkdown(raw);

    expect(shown).not.toBe(raw);
    expect(closingReply([{ kind: "text", text: raw }], Option.some(shown))).toEqual({
      steps: [],
      reply: Option.some(shown),
    });
    expect(closingReply([{ kind: "text", text: shown }], Option.some(raw)).steps).toEqual([]);
  });

  test("a run shows as streamed, else as saved", () => {
    const saved: AgentRun = {
      agent: "codex",
      model: "gpt-b",
      effort: "high",
      status: "done",
      startedAt: "2026-10-12T00:00:00.000Z",
      reply: "Saved reply.",
    };

    const live = fold([
      { type: "start", subject: "f1", agent: "claude" },
      { type: "text", text: "Looking." },
    ]);

    expect(runView(saved, Option.none(), false)).toEqual({
      agent: Option.some("codex"),
      settings: { model: "gpt-b", effort: "high" },
      status: Option.some("done"),
      running: false,
      compacting: false,
      steps: [],
      approvals: [],
      reply: Option.some("Saved reply."),
      suggestion: Option.none(),
      error: Option.none(),
      signedOut: false,
      interrupted: false,
      startedAt: Option.some("2026-10-12T00:00:00.000Z"),
      failedInARow: 0,
    });
    expect(runView(saved, Option.some(live), false)).toMatchObject({
      agent: Option.some("claude"),
      status: Option.some("running"),
      running: true,
      steps: [{ kind: "text", text: "Looking." }],
      reply: Option.some("Saved reply."),
    });
    // The streamed run picked no model, so the older run's does not show on it.
    expect(runView(saved, Option.some(live), false).settings).toEqual({
      model: undefined,
      effort: undefined,
    });

    const picked = fold([
      { type: "start", subject: "f1", agent: "claude", model: "opus", effort: "max" },
    ]);

    expect(runView(saved, Option.some(picked), false).settings).toEqual({
      model: "opus",
      effort: "max",
    });
  });

  test("a run the agent turned down for want of a sign-in says so, streamed or saved", () => {
    const signedOut = fold([
      { type: "start", subject: "f1", agent: "claude" },
      { type: "error", error: "Not logged in · Please run /login", signedOut: true },
    ]);

    expect(runView(undefined, Option.some(signedOut), false)).toMatchObject({
      status: Option.some("failed"),
      error: Option.some("Not logged in · Please run /login"),
      signedOut: true,
    });

    const saved: AgentRun = {
      agent: "claude",
      status: "failed",
      startedAt: "2026-10-12T00:00:00.000Z",
      error: "Not logged in · Please run /login",
      signedOut: true,
    };

    expect(runView(saved, Option.none(), false).signedOut).toBe(true);

    const retried = fold([
      { type: "start", subject: "f1", agent: "claude" },
      { type: "error", error: "Overloaded" },
    ]);

    // The retry failed for another reason, so the sign-in the saved run needed no longer shows.
    expect(runView(saved, Option.some(retried), false).signedOut).toBe(false);
  });

  test("a saved run marked running with no agent behind it was cut off", () => {
    const saved: AgentRun = {
      agent: "claude",
      status: "running",
      startedAt: "2026-10-12T00:00:00.000Z",
    };

    expect(runView(saved, Option.none(), false)).toMatchObject({
      status: Option.some("stopped"),
      running: false,
    });
    expect(runView(saved, Option.none(), true)).toMatchObject({
      status: Option.some("running"),
      running: true,
    });
    expect(runView(undefined, Option.none(), false)).toMatchObject({
      status: Option.none(),
      running: false,
    });
  });

  test("a saved run stopped because the app closed says it was interrupted, unless streaming", () => {
    const closed: AgentRun = {
      agent: "claude",
      status: "stopped",
      startedAt: "2026-10-12T00:00:00.000Z",
      interrupted: true,
    };

    const streamed = fold([{ type: "start", subject: "f1", agent: "claude" }, { type: "stopped" }]);

    expect(runView(closed, Option.none(), false).interrupted).toBe(true);
    expect(runView(closed, Option.some(streamed), false).interrupted).toBe(false);
    expect(runView({ ...closed, interrupted: false }, Option.none(), false).interrupted).toBe(
      false,
    );
  });
});

const requestWith = (extra: Partial<Feedback> = {}): Feedback => ({
  id: "a",
  at: "2026-10-12T00:00:00.000Z",
  author: "user",
  body: "Brighter",
  status: "open",
  ...extra,
});

describe("material state", () => {
  test("says an open request still prepares its material, and shows the first warning either way", () => {
    const context = { preparing: true, warnings: ["clip.mp4: failed", "frame.png: failed"] };

    expect(materialState(requestWith({ context }), true)).toEqual({
      preparing: true,
      warning: "clip.mp4: failed",
    });
    expect(materialState(requestWith({ context }), false)).toEqual({
      preparing: false,
      warning: "clip.mp4: failed",
    });
    expect(materialState(requestWith(), true)).toEqual({ preparing: false, warning: undefined });
  });
});

describe("tool calls in a row", () => {
  const read = { kind: "tool", name: "Read", detail: "brief.md" } as const;
  const shell = { kind: "tool", name: "shell", detail: "bun test" } as const;

  test("gather into one segment until the agent says something", () => {
    const steps: ReadonlyArray<RunStep> = [
      read,
      read,
      { kind: "text", text: "Now the cut." },
      shell,
      { kind: "text", text: "  " },
      read,
    ];

    expect(groupSteps(steps)).toEqual([
      { kind: "tools", key: 0, tools: [read, read] },
      { kind: "text", key: 2, text: "Now the cut." },
      { kind: "tools", key: 3, tools: [shell, read] },
    ]);
  });

  test("keep their key while more calls stream in", () => {
    const looking = { kind: "text", text: "Looking." } as const;

    expect(groupSteps([looking, read]).at(-1)?.key).toBe(1);
    expect(groupSteps([looking, read, read, shell]).at(-1)?.key).toBe(1);
  });

  test("sum up in plain words in each language", () => {
    expect(en.chat.stepSummary(9, false)).toBe("9 steps");
    expect(en.chat.stepSummary(1, false)).toBe("1 step");
    expect(en.chat.stepSummary(3, true)).toBe("Working · 3 steps");
    expect(ko.chat.stepSummary(9, false)).toBe("작업 과정 9단계");
    expect(ko.chat.stepSummary(1, false)).toBe("작업 과정 1단계");
    expect(ko.chat.stepSummary(3, true)).toBe("작업 중 · 3단계");
  });

  test("fold all steps without counting them", () => {
    expect(en.chat.showSteps).toBe("Show all steps");
    expect(ko.chat.showSteps).toBe("과정 모두 보기");
  });
});
