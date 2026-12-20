import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { CreativeRequest } from "../src/core/creative.ts";
import type { Feedback } from "../src/core/schema.ts";
import type { Concept } from "../src/core/storyboard.ts";
import { initialAdoptTracking, nextAdoptTracking, runningAdopt } from "../web/src/lib/adopt.ts";
import { shotOf } from "./adoptionFixtures.ts";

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
