import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { Composition } from "../src/core/composition.ts";
import type { CreativeRequest } from "../src/core/creative.ts";
import type { HistoryDoc, MediaChange, MediaVersion } from "../src/core/historySchema.ts";
import type { Feedback } from "../src/core/schema.ts";
import type { Concept } from "../src/core/storyboard.ts";
import { adoptedSpan, changedCuts, rowChangedCuts } from "../web/src/lib/adopt.ts";
import { productionFor, productionLineage } from "../web/src/lib/cut-lineage.ts";
import { shotOf, stillOf } from "./adoptionFixtures.ts";

const film = (...ids: string[]): Composition => ({
  version: 1,
  output: "Output.mp4",
  width: 1080,
  height: 1920,
  fps: { num: 30, den: 1 },
  scenes: ids.map((id) => ({ id, frames: 30, background: "#000000", layers: [] })),
});

const productionPlan: Concept = {
  title: "Plan",
  why: "Why",
  shots: [shotOf("s1", 1), shotOf("s2", 1), shotOf("s3", 1)],
};

const rowPlan = (cuts: Concept["shots"]): Concept => ({ title: "Row", why: "Why", shots: cuts });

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

const changedFor = (
  feedback: readonly Feedback[],
  history: HistoryDoc,
  live: Composition,
  row: Concept,
): readonly string[] =>
  rowChangedCuts({
    lineage: productionLineage(feedback, history, live),
    version: { id: "v-row" },
    row,
    film: live,
  });

const chainOf = (
  feedback: readonly Feedback[],
  history: HistoryDoc,
  live: Composition,
): readonly string[] =>
  productionLineage(feedback, history, live).map((production) => production.feedback.id);

describe("changed cuts between a row and the video's production", () => {
  test("a row whose cut 2 line changed counts that cut", () => {
    const edited = rowPlan([
      shotOf("s1", 1),
      { ...shotOf("s2", 1), line: "New line" },
      shotOf("s3", 1),
    ]);

    expect(changedCuts(productionPlan, edited, film("s1", "s2", "s3"))).toEqual(["s2"]);
  });

  test("a cut whose only difference is its still doesn't count", () => {
    const stilled = rowPlan([
      shotOf("s1", 1),
      { ...shotOf("s2", 1), still: stillOf("s2", "a".repeat(64)) },
      shotOf("s3", 1),
    ]);

    expect(changedCuts(productionPlan, stilled, film("s1", "s2", "s3"))).toEqual([]);
  });

  test("a new cut that doesn't play in the film doesn't count", () => {
    const added = rowPlan([shotOf("s1", 1), shotOf("s2", 1), shotOf("s4", 1)]);

    expect(changedCuts(productionPlan, added, film("s1", "s2", "s3"))).toEqual([]);
  });
});

describe("which cuts of a row changed from the film's production", () => {
  const prior: Concept = concept([
    lineShot("s1", "old 1"),
    lineShot("s2", "old 2"),
    lineShot("s3", "old 3"),
  ]);

  const adopted: Concept = concept([
    lineShot("s1", "plan 1"),
    lineShot("s2", "new 2"),
    lineShot("s3", "old 3"),
  ]);

  const creative = {
    kind: "produce",
    base: "base",
    plan: adopted,
    adopt: { shots: ["s2"], revision: "rev" },
  } satisfies CreativeRequest;

  const priorFeedback = fullFeedback("prior", prior.shots);
  const adoptedFeedback = produceFeedback("adopted", creative);

  const lineage = [
    { feedback: adoptedFeedback, plan: adopted },
    { feedback: priorFeedback, plan: prior },
  ];

  const live = film("s1", "s2", "s3");

  test("an adopt production compares adopted cuts with its plan and others with the production before", () => {
    const row = rowPlan([
      lineShot("s1", "old 1"),
      lineShot("s2", "old 2"),
      lineShot("s3", "old 3"),
    ]);

    expect(
      rowChangedCuts({
        lineage,
        version: { id: "v9" },
        row,
        film: live,
      }),
    ).toEqual(["s2"]);
  });

  test("cuts absent from the adopted subset and any prior plan don't count", () => {
    const row = rowPlan([lineShot("s1", "new 1"), lineShot("s2", "old 2")]);

    expect(
      rowChangedCuts({
        lineage: [{ feedback: adoptedFeedback, plan: adopted }],
        version: { id: "v9" },
        row,
        film: live,
      }),
    ).toEqual(["s2"]);
  });

  test("the production's base row and rows made from the video have no changed cuts", () => {
    const row = rowPlan(prior.shots);

    expect(
      rowChangedCuts({
        lineage,
        version: { id: creative.base },
        row,
        film: live,
      }),
    ).toEqual([]);

    expect(
      rowChangedCuts({
        lineage,
        version: { id: "v10", origin: "film" },
        row,
        film: live,
      }),
    ).toEqual([]);
  });
});

describe("the film baseline across several productions", () => {
  const oldShots = [lineShot("a", "old a"), lineShot("b", "old b"), lineShot("c", "old c")];

  test("folds A adopting a, then B adopting b", () => {
    const p0 = fullFeedback("p0", oldShots);

    const a = adoptFeedback(
      "a",
      "base-a",
      [lineShot("a", "a1"), lineShot("b", "old b"), lineShot("c", "old c")],
      ["a"],
    );

    const b = adoptFeedback(
      "b",
      "base-b",
      [lineShot("a", "a1"), lineShot("b", "b1"), lineShot("c", "old c")],
      ["b"],
    );

    const history = historyDoc(
      [videoVersion("v0", "p0"), videoVersion("v1", "a"), videoVersion("v2", "b")],
      "v2",
      [mediaChange("e1", "v0", "v1", "a"), mediaChange("e2", "v1", "v2", "b")],
    );

    const feedback = [p0, a, b];
    const live = film("a", "b", "c");

    expect(chainOf(feedback, history, live)).toEqual(["b", "a", "p0"]);
    expect(
      changedFor(
        feedback,
        history,
        live,
        concept([lineShot("a", "a1"), lineShot("b", "b1"), lineShot("c", "old c")]),
      ),
    ).toEqual([]);
    expect(
      changedFor(
        feedback,
        history,
        live,
        concept([lineShot("a", "old a"), lineShot("b", "b1"), lineShot("c", "old c")]),
      ),
    ).toEqual(["a"]);
  });

  test("ignores an unapplied edit in A's plan when B adopts another shot", () => {
    const p0 = fullFeedback("p0", oldShots);

    const a = adoptFeedback(
      "a",
      "base-a",
      [lineShot("a", "a1"), lineShot("b", "draft b"), lineShot("c", "old c")],
      ["a"],
    );

    const b = adoptFeedback(
      "b",
      "base-b",
      [lineShot("a", "a1"), lineShot("b", "draft b"), lineShot("c", "c1")],
      ["c"],
    );

    const history = historyDoc(
      [videoVersion("v0", "p0"), videoVersion("v1", "a"), videoVersion("v2", "b")],
      "v2",
      [mediaChange("e1", "v0", "v1", "a"), mediaChange("e2", "v1", "v2", "b")],
    );

    const feedback = [p0, a, b];
    const live = film("a", "b", "c");

    expect(chainOf(feedback, history, live)).toEqual(["b", "a", "p0"]);
    expect(
      changedFor(
        feedback,
        history,
        live,
        concept([lineShot("a", "a1"), lineShot("b", "old b"), lineShot("c", "c1")]),
      ),
    ).toEqual([]);
    expect(
      changedFor(
        feedback,
        history,
        live,
        concept([lineShot("a", "old a"), lineShot("b", "old b"), lineShot("c", "c1")]),
      ),
    ).toEqual(["a"]);
    expect(
      changedFor(
        feedback,
        history,
        live,
        concept([lineShot("a", "a1"), lineShot("b", "draft b"), lineShot("c", "c1")]),
      ),
    ).toEqual(["b"]);
  });

  test("keeps the lineage chain when A's row has fewer shots than the film", () => {
    const p0 = fullFeedback("p0", oldShots);
    const a = adoptFeedback("a", "base-a", [lineShot("a", "a1")], ["a"]);

    const b = adoptFeedback("b", "base-b", [lineShot("a", "a1"), lineShot("b", "b1")], ["b"]);

    const history = historyDoc(
      [videoVersion("v0", "p0"), videoVersion("v1", "a"), videoVersion("v2", "b")],
      "v2",
      [mediaChange("e1", "v0", "v1", "a"), mediaChange("e2", "v1", "v2", "b")],
    );

    const feedback = [p0, a, b];
    const live = film("a", "b", "c");

    expect(Option.getOrThrow(productionFor(feedback, history, live)).feedback.id).toBe("p0");
    expect(chainOf(feedback, history, live)).toEqual(["b", "a", "p0"]);
    expect(
      changedFor(
        feedback,
        history,
        live,
        concept([lineShot("a", "a1"), lineShot("b", "b1"), lineShot("c", "old c")]),
      ),
    ).toEqual([]);
    expect(
      changedFor(
        feedback,
        history,
        live,
        concept([lineShot("a", "old a"), lineShot("b", "b1"), lineShot("c", "old c")]),
      ),
    ).toEqual(["a"]);
  });

  test("a short-row adopt suppresses its own base row and compares against it", () => {
    const p0 = produceFeedback("p0", {
      kind: "produce",
      base: "r0",
      plan: concept(oldShots),
    });

    const a1 = adoptFeedback("a1", "ra", [lineShot("a", "a1")], ["a"]);

    const history = historyDoc([videoVersion("v0", "p0"), videoVersion("v1", "a1")], "v1", [
      mediaChange("e1", "v0", "v1", "a1"),
    ]);

    const feedback = [p0, a1];
    const live = film("a", "b", "c");
    const lineage = productionLineage(feedback, history, live);

    expect(Option.getOrThrow(productionFor(feedback, history, live)).feedback.id).toBe("p0");
    expect(chainOf(feedback, history, live)).toEqual(["a1", "p0"]);
    expect(
      rowChangedCuts({
        lineage,
        version: { id: "r0" },
        row: rowPlan(oldShots),
        film: live,
      }),
    ).toEqual(["a"]);
    expect(
      rowChangedCuts({
        lineage,
        version: { id: "ra" },
        row: rowPlan([lineShot("a", "old a")]),
        film: live,
      }),
    ).toEqual([]);
  });
});

describe("the span of the adopted scenes in a film", () => {
  const live = film("s1", "s2", "s3");
  const longer = film("s1", "s2", "s3", "s4", "s5", "s6");

  test("covers the first contiguous run of adopted scenes in film order", () => {
    expect(Option.getOrUndefined(adoptedSpan(live, ["s2"]))).toEqual({ start: 1, end: 2 });
    expect(Option.getOrUndefined(adoptedSpan(live, ["s3", "s1"]))).toEqual({ start: 0, end: 1 });
    expect(Option.getOrUndefined(adoptedSpan(longer, ["s2", "s6"]))).toEqual({
      start: 1,
      end: 2,
    });
    expect(Option.getOrUndefined(adoptedSpan(longer, ["s1", "s2"]))).toEqual({
      start: 0,
      end: 2,
    });
    expect(Option.getOrUndefined(adoptedSpan(longer, ["s6", "s3", "s2"]))).toEqual({
      start: 1,
      end: 3,
    });
  });

  test("needs every adopted cut to be a scene of the film", () => {
    expect(Option.getOrUndefined(adoptedSpan(live, ["s2", "missing"]))).toBeUndefined();
    expect(Option.getOrUndefined(adoptedSpan(live, []))).toBeUndefined();
  });
});
