import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import { retimeClip, sliceClip } from "../src/core/clipSlice.ts";
import { defineVideo, type Composition, type Scene } from "../src/core/composition.ts";
import type { Planning, PlanVersion } from "../src/core/planning.ts";
import type { ShotRef } from "../src/core/shotRef.ts";
import type { Concept, Shot } from "../src/core/storyboard.ts";
import type { Feedback, ItemDetail } from "../web/src/api.ts";
import { cutOnCanvas, selectedCutCanvasOpen } from "../web/src/lib/cut-canvas.ts";
import { productionFor, type Production } from "../web/src/lib/cut-lineage.ts";
import { cutMap, pieceOf } from "../web/src/lib/cut-map.ts";
import type { Target } from "../web/src/lib/target.ts";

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

const production = (id: string, base?: string, shots: readonly string[] = ["a"]): Feedback => {
  const creative = { kind: "produce" as const, plan: plan(shots) };

  return {
    id,
    at,
    author: "me",
    body: "Make",
    status: "open",
    creative: base === undefined ? creative : { ...creative, base },
  };
};

const book = (versions: PlanVersion[], current?: string): Planning => {
  const planning: Planning = { version: 1, created: at, versions, drafts: [] };

  return current === undefined ? planning : { ...planning, current };
};

const scene = (id: string, frames = 30, clip?: Scene["clip"]): Scene => {
  const base: Scene = { id, frames, background: "#000000", layers: [] };

  return clip === undefined ? base : { ...base, clip };
};

const filmOf = (scenes: readonly Scene[]): Composition =>
  defineVideo({
    version: 1,
    output: "Output.mp4",
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    scenes: [...scenes],
  });

function cutOf(film: Composition, filmProduction: Production, shotId: string): ShotRef {
  const { segments } = cutMap(film, filmProduction.plan);

  const index = segments.findIndex(
    (segment) => segment.kind !== "extra" && segment.shot.id === shotId,
  );

  const segment = segments[index];

  if (segment === undefined || segment.kind === "extra" || segment.shot.id === undefined)
    throw new Error("Cut is missing from the film");

  const piece = pieceOf(segments, index);

  const cut = {
    production: filmProduction.feedback.id,
    shot: segment.shot.id,
    number: segment.number,
  };

  return piece === undefined ? cut : { ...cut, piece };
}

const item = (feedback: Feedback[], planning?: Planning): ItemDetail => {
  const detail: ItemDetail = {
    revisions: { item: "item", planning: "plan", history: "none", kept: "none" },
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

  test("opens the production-time base version, not current, for a piece cut ref", () => {
    const source = scene("a", 60);

    const films: ReadonlyArray<readonly [string, Composition]> = [
      [
        "split",
        filmOf([
          sliceClip(source, 30, 60, "a-late"),
          scene("b", 30),
          sliceClip(source, 0, 30, "a-early"),
        ]),
      ],
      ["speed change", filmOf([retimeClip(source, 2), scene("b", 30)])],
    ];

    const detail = item(
      [production("prod", "v1", ["a", "b"])],
      book([version("v1", ["a", "b"]), version("v2", ["b", "a"], { feedbackId: "plan-v2" })], "v2"),
    );

    const results = films.map(([name, film]) => {
      const found = Option.getOrThrow(productionFor(detail.doc.feedback, detail.history, film));
      const cut = cutOf(film, found, "a");

      return [name, cut, Option.getOrThrow(cutOnCanvas(detail, cut))];
    });

    const expected = {
      pick: { id: "plan-v1", index: 0, version: "v1" },
      selected: [1],
      shotIds: ["a"],
    };

    expect(results).toEqual([
      [
        "split",
        { production: "prod", shot: "a", number: 1, piece: { index: 1, count: 2 } },
        expected,
      ],
      ["speed change", { production: "prod", shot: "a", number: 1 }, expected],
    ]);
  });
});

const cutTarget = (cut: ShotRef, start = 0, end = 1): Target => ({
  start,
  end,
  cut: { ...cut, start, end },
});

describe("selectedCutCanvasOpen", () => {
  const unlocked = { blocked: false, history: false, caption: false, merging: false };

  const detail = item(
    [production("prod", "v1")],
    book([version("v1", ["a", "b", "c"], { feedbackId: "plan-1", index: 1 })]),
  );

  test("opens the plan version with the cut's shots selected", () => {
    expect(
      Option.getOrUndefined(
        selectedCutCanvasOpen(
          detail,
          cutTarget({ production: "prod", shot: "b", number: 5 }),
          unlocked,
        ),
      ),
    ).toEqual({
      pick: { id: "plan-1", index: 1, version: "v1" },
      jump: { version: "v1", target: { selected: [2], shotIds: ["b"] } },
    });
  });

  test("selects every cut's shot for a multi-cut row and a split piece", () => {
    const multi = selectedCutCanvasOpen(
      detail,
      cutTarget({
        production: "prod",
        shot: "c",
        number: 3,
        rest: [{ shot: "a", number: 1 }],
      }),
      unlocked,
    );

    expect(Option.getOrUndefined(multi)?.jump.target).toEqual({
      selected: [1, 3],
      shotIds: ["a", "c"],
    });

    const piece = selectedCutCanvasOpen(
      detail,
      cutTarget({
        production: "prod",
        shot: "a",
        number: 1,
        piece: { index: 2, count: 2 },
      }),
      unlocked,
    );

    expect(Option.getOrUndefined(piece)?.jump.target).toEqual({ selected: [1], shotIds: ["a"] });
  });

  test("is none while an edit, preview, history, caption or merge locks the editor", () => {
    const selected = cutTarget({ production: "prod", shot: "a", number: 1 });

    expect(Option.isSome(selectedCutCanvasOpen(detail, selected, unlocked))).toBe(true);

    for (const lock of ["blocked", "history", "caption", "merging"] as const)
      expect(
        Option.isNone(selectedCutCanvasOpen(detail, selected, { ...unlocked, [lock]: true })),
      ).toBe(true);
  });

  test("is none with no cut selected, a range moved off the cut, or a cut the plan version lacks", () => {
    const selected = cutTarget({ production: "prod", shot: "a", number: 1 });

    expect(Option.isNone(selectedCutCanvasOpen(detail, {}, unlocked))).toBe(true);
    expect(Option.isNone(selectedCutCanvasOpen(detail, { start: 1, end: 2 }, unlocked))).toBe(true);
    expect(
      Option.isNone(selectedCutCanvasOpen(detail, { ...selected, start: 0.5 }, unlocked)),
    ).toBe(true);
    expect(
      Option.isNone(
        selectedCutCanvasOpen(
          item([production("prod", "v1")], book([version("v1", ["b"])])),
          selected,
          unlocked,
        ),
      ),
    ).toBe(true);
  });
});
