import { expect, test } from "bun:test";

import type { Planning, PlanVersion } from "../src/core/planning.ts";
import { planningEntry } from "../web/src/lib/planning-entry.ts";

const shot = { seconds: 2, sketch: "", visual: "Moon", line: "", purpose: "Opening" };

function board(id: string, title: string, extra: Partial<PlanVersion> = {}): PlanVersion {
  return {
    id,
    feedbackId: `feedback-${id}`,
    index: 0,
    at: "2026-01-01T00:00:00.000Z",
    value: { kind: "board", plan: { title, why: "Because", shots: [shot] } },
    ...extra,
  };
}

function book(versions: PlanVersion[], extra: Partial<Planning> = {}): Planning {
  return { version: 1, created: "created", versions, drafts: [], ...extra };
}

test("opens the working row's version even when a newer film row exists", () => {
  const working = board("v9", "My edit", { origin: "edit" });
  const film = board("v10", "From the video", { origin: "film" });

  const subject = book([working, film], {
    current: "v9",
    canvas: {
      items: [
        { id: "main", kind: "row", x: 0, y: 0, version: "v9" },
        { id: "row-film", kind: "row", x: 0, y: 440, version: "v10" },
      ],
    },
  });

  expect(planningEntry(subject)).toEqual({
    pick: { id: "feedback-v9", index: 0, version: "v9" },
    rowId: "main",
  });
});

test("opens the storyboard behind an ideas current version, and its row", () => {
  const storyboard = board("v11", "Board");

  const ideas: PlanVersion = {
    id: "v12",
    feedbackId: "feedback-v12",
    index: 0,
    at: "2026-01-03T00:00:00.000Z",
    parent: "v11",
    value: {
      kind: "ideas",
      ideas: [{ title: "Idea", premise: "Premise", hook: "Hook", why: "Why", seconds: 3 }],
    },
  };

  const canvas = {
    items: [{ id: "row-board", kind: "row" as const, x: 0, y: 0, version: "v11" }],
  };

  expect(planningEntry(book([storyboard, ideas], { current: "v12", canvas }))).toEqual({
    pick: { id: "feedback-v11", index: 0, version: "v11" },
    rowId: "row-board",
  });
});

test("falls back to the newest board row, then the newest version without a row", () => {
  const older = board("v1", "First");
  const newer = board("v2", "Second");

  const ideas: PlanVersion = {
    id: "v3",
    feedbackId: "feedback-v3",
    index: 0,
    at: "2026-01-02T00:00:00.000Z",
    value: {
      kind: "ideas",
      ideas: [{ title: "Idea", premise: "Premise", hook: "Hook", why: "Why", seconds: 3 }],
    },
  };

  const canvas = {
    items: [
      { id: "row-1", kind: "row" as const, x: 0, y: 0, version: "v1" },
      { id: "row-2", kind: "row" as const, x: 0, y: 440, version: "v2" },
    ],
  };

  expect(planningEntry(book([older, newer, ideas], { canvas }))).toEqual({
    pick: { id: "feedback-v2", index: 0, version: "v2" },
    rowId: "row-2",
  });

  expect(planningEntry(book([ideas], { canvas }))).toEqual({
    pick: { id: "feedback-v3", index: 0, version: "v3" },
    rowId: undefined,
  });

  expect(planningEntry(book([]))).toBeUndefined();
  expect(planningEntry(undefined)).toBeUndefined();
});
