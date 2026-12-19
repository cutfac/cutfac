import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { Planning, PlanVersion } from "../src/core/planning.ts";
import type { Concept, Shot } from "../src/core/storyboard.ts";
import type { Feedback, ItemDetail } from "../web/src/api.ts";
import { cutOnCanvas } from "../web/src/lib/cut-canvas.ts";

const at = "2026-01-01T00:00:00.000Z";

const shot = (id: string): Shot => ({
  id,
  seconds: 1,
  sketch: "🌱",
  visual: `Shot ${id}`,
  line: "",
  purpose: "Beat",
});

const plan = (ids: readonly string[]): Concept => ({
  title: "Plan",
  why: "Test",
  shots: ids.map(shot),
});

const version = (
  id: string,
  shots: readonly string[],
  { feedbackId = `plan-${id}`, index = 0 } = {},
): PlanVersion => ({
  id,
  feedbackId,
  index,
  at,
  value: { kind: "board", plan: plan(shots) },
});

const production = (id: string, base?: string): Feedback => {
  const creative = { kind: "produce" as const, plan: plan(["a"]) };

  return {
    id,
    at,
    author: "me",
    body: "Make",
    status: "open",
    creative: base === undefined ? creative : { ...creative, base },
  };
};

const book = (versions: PlanVersion[]): Planning => ({
  version: 1,
  created: at,
  versions,
  drafts: [],
});

const item = (feedback: Feedback[], planning?: Planning): ItemDetail => {
  const detail: ItemDetail = {
    id: "video",
    dir: "items/video",
    running: false,
    media: [],
    references: [],
    docs: {},
    doc: { title: "Test", status: "drafting", feedback, sources: [], sessions: {} },
    history: { cursor: 0, entries: [], versions: [], heads: {} },
    updatedAt: 0,
  };

  return planning === undefined ? detail : { ...detail, planning };
};

describe("cutOnCanvas", () => {
  test("finds the production's plan version and the cut's position in it", () => {
    const video = item(
      [production("prod", "v1")],
      book([version("v1", ["a", "b", "c"], { feedbackId: "plan-feedback", index: 2 })]),
    );

    const result = cutOnCanvas(video, { production: "prod", shot: "b", number: 5 });

    expect(Option.getOrUndefined(result)).toEqual({
      pick: { id: "plan-feedback", index: 2, version: "v1" },
      selected: [2],
      shotIds: ["b"],
    });
  });

  test("is none when the production or its plan version is missing", () => {
    const cut = { production: "prod", shot: "a", number: 1 };
    const versions = book([version("v1", ["a"])]);

    expect(Option.isNone(cutOnCanvas(item([]), cut))).toBe(true);
    expect(Option.isNone(cutOnCanvas(item([production("other", "v1")], versions), cut))).toBe(true);
    expect(Option.isNone(cutOnCanvas(item([production("prod")], versions), cut))).toBe(true);
    expect(
      Option.isNone(
        cutOnCanvas(
          item(
            [
              {
                ...production("prod", "v1"),
                creative: { ...production("prod", "v1").creative!, kind: "board" },
              },
            ],
            versions,
          ),
          cut,
        ),
      ),
    ).toBe(true);
    expect(Option.isNone(cutOnCanvas(item([production("prod", "v1")]), cut))).toBe(true);
    expect(
      Option.isNone(
        cutOnCanvas(item([production("prod", "v1")], book([version("v2", ["a"])])), cut),
      ),
    ).toBe(true);
  });

  test("skips shots no longer in the plan version, and is none when none are", () => {
    const video = item([production("prod", "v1")], book([version("v1", ["a", "c"])]));

    const result = cutOnCanvas(video, {
      production: "prod",
      shot: "a",
      number: 1,
      rest: [
        { shot: "gone", number: 2 },
        { shot: "c", number: 3 },
      ],
    });

    expect(Option.getOrUndefined(result)).toMatchObject({
      selected: [1, 2],
      shotIds: ["a", "c"],
    });

    const missing = item([production("prod", "v1")], book([version("v1", ["c"])]));

    expect(Option.isNone(cutOnCanvas(missing, { production: "prod", shot: "a", number: 1 }))).toBe(
      true,
    );
  });

  test("orders several cuts by their position in the plan, not the cut's order", () => {
    const video = item([production("prod", "v1")], book([version("v1", ["a", "b", "c"])]));

    const result = cutOnCanvas(video, {
      production: "prod",
      shot: "c",
      number: 3,
      rest: [{ shot: "b", number: 2 }],
    });

    expect(Option.getOrUndefined(result)).toMatchObject({
      selected: [2, 3],
      shotIds: ["b", "c"],
    });
  });
});
