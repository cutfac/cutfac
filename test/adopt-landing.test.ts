import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { Composition } from "../src/core/composition.ts";
import type { CreativeRequest } from "../src/core/creative.ts";
import type { HistoryDoc, MediaChange, MediaVersion } from "../src/core/historySchema.ts";
import type { Feedback } from "../src/core/schema.ts";
import type { Concept } from "../src/core/storyboard.ts";
import {
  adoptLanding,
  initialAdoptTracking,
  nextAdoptTracking,
  runningAdopt,
} from "../web/src/lib/adopt.ts";
import { shotOf } from "./adoptionFixtures.ts";

const film = (...ids: string[]): Composition => ({
  version: 1,
  output: "Output.mp4",
  width: 1080,
  height: 1920,
  fps: { num: 30, den: 1 },
  scenes: ids.map((id) => ({ id, frames: 30, background: "#000000", layers: [] })),
});

const lineShot = (id: string, line: string) => ({ ...shotOf(id, 1), line });

const concept = (cuts: Concept["shots"]): Concept => ({ title: "Plan", why: "Why", shots: cuts });

const produceFeedback = (id: string, creative: CreativeRequest): Feedback => ({
  id,
  at: "2026-01-01T00:00:00.000Z",
  author: "me",
  body: "Make",
  status: "open",
  creative,
});

const fullFeedback = (id: string, cuts: Concept["shots"]): Feedback =>
  produceFeedback(id, { kind: "produce", plan: concept(cuts) });

const adoptFeedback = (
  id: string,
  base: string,
  cuts: Concept["shots"],
  adopted: [string, ...string[]],
): Feedback =>
  produceFeedback(id, {
    kind: "produce",
    base,
    plan: concept(cuts),
    adopt: { shots: adopted, revision: "rev" },
  });

const videoVersion = (id: string, feedbackId?: string): MediaVersion => {
  const version: MediaVersion = {
    id,
    media: "Output.mp4",
    file: `History/${id}.mp4`,
    at: "2026-01-01T00:00:00.000Z",
    size: 1,
  };

  return feedbackId === undefined ? version : { ...version, feedbackId };
};

const mediaChange = (id: string, from: string, to: string, feedbackId?: string): MediaChange => {
  const change: MediaChange = {
    kind: "media",
    id,
    at: "2026-01-01T00:00:00.000Z",
    media: "Output.mp4",
    from,
    to,
    cause: "edit",
  };

  return feedbackId === undefined ? change : { ...change, feedbackId };
};

const historyDoc = (
  versions: readonly MediaVersion[],
  head: string,
  entries: readonly MediaChange[] = [],
): HistoryDoc => ({
  cursor: entries.length,
  entries: [...entries],
  versions: [...versions],
  heads: { "Output.mp4": { version: head, size: 1, mtime: 1 } },
});

const at = (minute: number, second = 0) =>
  `2026-01-01T00:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`;

const withRunStatus = (
  entry: Feedback,
  status: "running" | "done" | "failed" | "stopped",
): Feedback => ({
  ...entry,
  run: { agent: "claude", status, startedAt: at(0) },
});

const queued = (entry: Feedback): Feedback => ({ ...entry, waiting: "claude" });

const resolved = (entry: Feedback): Feedback => ({ ...entry, status: "resolved" });

const madeHistory = () =>
  historyDoc([videoVersion("v0", "prior"), videoVersion("v1", "apply")], "v1", [
    mediaChange("e1", "v0", "v1", "apply"),
  ]);

const restoredVersion = (id: string, feedbackId: string, source: string): MediaVersion => ({
  ...videoVersion(id, feedbackId),
  cause: "restore",
  source,
});

describe("the apply request running on a version", () => {
  const plan = [lineShot("s1", "new 1"), lineShot("s2", "new 2")];

  const request = (id: string, base: string, adopted: [string, ...string[]]) =>
    adoptFeedback(id, base, plan, adopted);

  test("only a running or board-agent queued request counts, ignoring finished or closed ones", () => {
    const waiting = queued(request("queued", "v1", ["s2"]));
    const running = withRunStatus(request("running", "v1", ["s1", "s2"]), "running");
    const copy = request("copy", "v1", ["s1"]);
    const done = withRunStatus(copy, "done");
    const failed = withRunStatus(copy, "failed");
    const stopped = withRunStatus(copy, "stopped");

    expect(Option.getOrUndefined(runningAdopt([waiting], "v1"))).toEqual({
      feedback: "queued",
      shots: ["s2"],
    });
    expect(Option.getOrUndefined(runningAdopt([running], "v1"))).toEqual({
      feedback: "running",
      shots: ["s1", "s2"],
    });
    expect(runningAdopt([copy], "v1")).toEqual(Option.none());
    expect(runningAdopt([done], "v1")).toEqual(Option.none());
    expect(runningAdopt([failed], "v1")).toEqual(Option.none());
    expect(runningAdopt([stopped], "v1")).toEqual(Option.none());
    expect(runningAdopt([resolved(waiting)], "v1")).toEqual(Option.none());
    expect(runningAdopt([{ ...copy, decision: "approved" }], "v1")).toEqual(Option.none());
  });

  test("the newest running apply for the version wins, ignoring other versions and other requests", () => {
    const first = queued(request("first", "v1", ["s1"]));
    const second = withRunStatus(request("second", "v1", ["s1", "s2"]), "running");
    const other = queued(request("other", "v2", ["s1"]));
    const done = withRunStatus(request("done", "v1", ["s1"]), "done");
    const full = fullFeedback("full", plan);

    expect(Option.getOrUndefined(runningAdopt([first, other, second, full, done], "v1"))).toEqual({
      feedback: "second",
      shots: ["s1", "s2"],
    });
    expect(runningAdopt([other], "v1")).toEqual(Option.none());
    expect(runningAdopt([full], "v1")).toEqual(Option.none());
    expect(runningAdopt([], "v1")).toEqual(Option.none());
  });
});

describe("arming apply requests to land", () => {
  const prior = fullFeedback("prior", [lineShot("a", "old a")]);

  const apply = (id: string, status?: "running" | "done" | "failed" | "stopped") => {
    const entry = adoptFeedback(id, "base", [lineShot("a", "a1")], ["a"]);

    return status === undefined ? entry : withRunStatus(entry, status);
  };

  test("an editor that opens while an apply can still land arms it, but not settled or closed ones", () => {
    const tracking = initialAdoptTracking([
      prior,
      queued(apply("queued")),
      apply("running", "running"),
      apply("copy"),
      apply("done", "done"),
      apply("failed", "failed"),
      apply("stopped", "stopped"),
      resolved(apply("resolved")),
      { ...apply("decided"), decision: "approved" },
    ]);

    expect([...tracking.seen]).toEqual([
      "queued",
      "running",
      "copy",
      "done",
      "failed",
      "stopped",
      "resolved",
      "decided",
    ]);
    expect([...tracking.armed]).toEqual(["queued", "running", "copy"]);
  });

  test("a window open before the apply arms it when it arrives, even if it already finished", () => {
    const previous = initialAdoptTracking([prior]);
    const arrived = nextAdoptTracking(previous, [prior, apply("new", "done")]);

    expect([...arrived.armed]).toEqual(["new"]);
    expect(nextAdoptTracking(arrived, [prior, apply("new", "done")])).toBe(arrived);
  });
});

describe("what an armed apply request should do against the film", () => {
  const oldShots = [lineShot("a", "old a"), lineShot("b", "old b"), lineShot("c", "old c")];
  const newShots = [lineShot("a", "a1"), lineShot("b", "old b"), lineShot("c", "old c")];
  const prior = fullFeedback("prior", oldShots);
  const live = film("a", "b", "c");

  const applied = (status?: "running" | "done" | "failed" | "stopped") => {
    const entry = adoptFeedback("apply", "row", newShots, ["a"]);

    return status === undefined ? entry : withRunStatus(entry, status);
  };

  test("a finished request whose production made the film lands on its cuts", () => {
    const request = applied("done");

    expect(adoptLanding(request, [prior, request], madeHistory(), live)).toEqual({
      kind: "land",
      span: { start: 0, end: 1 },
    });
  });

  test("running or board-agent queued requests wait", () => {
    const running = applied("running");
    const waiting = queued(applied());

    expect(adoptLanding(running, [prior, running], madeHistory(), live)).toEqual({
      kind: "wait",
    });
    expect(adoptLanding(waiting, [prior, waiting], madeHistory(), live)).toEqual({
      kind: "wait",
    });
  });

  test("failed or stopped requests are dropped", () => {
    for (const status of ["failed", "stopped"] as const) {
      const request = applied(status);

      expect(adoptLanding(request, [prior, request], madeHistory(), live)).toEqual({
        kind: "drop",
      });
    }
  });

  test("a copy-paste request waits while open, lands when the film is made, and drops when closed without it", () => {
    const oldHistory = historyDoc([videoVersion("v0", "prior")], "v0", []);
    const copy = applied();

    expect(adoptLanding(copy, [prior, copy], oldHistory, live)).toEqual({ kind: "wait" });

    const made = resolved(copy);

    expect(adoptLanding(made, [prior, made], madeHistory(), live)).toEqual({
      kind: "land",
      span: { start: 0, end: 1 },
    });

    const withoutFilm = resolved(copy);

    expect(adoptLanding(withoutFilm, [prior, withoutFilm], oldHistory, live)).toEqual({
      kind: "drop",
    });

    const decided = { ...copy, decision: "approved" as const };

    expect(adoptLanding(decided, [prior, decided], oldHistory, live)).toEqual({ kind: "drop" });
  });

  test("a finished request undone by a restore or marked restored is dropped", () => {
    const request = applied("done");

    const undone = historyDoc(
      [
        videoVersion("v0", "prior"),
        videoVersion("v1", "apply"),
        restoredVersion("v2", "apply", "v0"),
      ],
      "v2",
      [mediaChange("e1", "v0", "v1", "apply"), mediaChange("e2", "v1", "v2", "apply")],
    );

    expect(adoptLanding(request, [prior, request], undone, live)).toEqual({ kind: "drop" });

    const marked = { ...request, decision: "restored" as const };
    const untouched = historyDoc([videoVersion("v0", "prior")], "v0", []);

    expect(adoptLanding(marked, [prior, marked], untouched, live)).toEqual({ kind: "drop" });
  });

  test("a request whose saved version was replaced from the history panel is dropped", () => {
    const request = applied("done");

    const reverted = { ...videoVersion("v2"), cause: "version" as const, source: "v0" };

    const revertedChange: MediaChange = { ...mediaChange("e2", "v1", "v2"), cause: "version" };

    const history = historyDoc(
      [videoVersion("v0", "prior"), videoVersion("v1", "apply"), reverted],
      "v2",
      [mediaChange("e1", "v0", "v1", "apply"), revertedChange],
    );

    expect(adoptLanding(request, [prior, request], history, live)).toEqual({ kind: "drop" });

    const copy = resolved(applied());

    expect(adoptLanding(copy, [prior, copy], history, live)).toEqual({ kind: "drop" });
  });

  test("a finished request a later production superseded is dropped", () => {
    const request = applied("done");

    const later = fullFeedback("later", [
      lineShot("a", "a2"),
      lineShot("b", "old b"),
      lineShot("c", "old c"),
    ]);

    const feedback = [prior, request, later];

    const history = historyDoc(
      [videoVersion("v0", "prior"), videoVersion("v1", "apply"), videoVersion("v2", "later")],
      "v2",
      [mediaChange("e1", "v0", "v1", "apply"), mediaChange("e2", "v1", "v2", "later")],
    );

    expect(adoptLanding(request, feedback, history, live)).toEqual({ kind: "drop" });
  });

  test("a finished request whose film has not caught up yet keeps waiting", () => {
    const request = applied("done");
    const history = historyDoc([videoVersion("v0", "prior")], "v0", []);

    expect(adoptLanding(request, [prior, request], history, live)).toEqual({ kind: "wait" });
  });

  test("a second window that arms a request arriving already finished lands it", () => {
    const request = applied("done");
    const feedback = [prior, request];
    const tracking = nextAdoptTracking(initialAdoptTracking([prior]), feedback);
    const armed = feedback.find((entry) => tracking.armed.has(entry.id));

    expect(armed).toBe(request);
    expect(adoptLanding(armed!, feedback, madeHistory(), live)).toEqual({
      kind: "land",
      span: { start: 0, end: 1 },
    });
  });
});
