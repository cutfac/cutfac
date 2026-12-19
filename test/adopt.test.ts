import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { AdoptionPreview } from "../src/core/adoptionSchema.ts";
import type { Composition } from "../src/core/composition.ts";
import type { CreativeRequest } from "../src/core/creative.ts";
import type { HistoryDoc, MediaChange, MediaVersion } from "../src/core/historySchema.ts";
import type { Feedback } from "../src/core/schema.ts";
import type { Concept } from "../src/core/storyboard.ts";
import { adoptEn } from "../web/src/i18n/adopt-en.ts";
import { adoptKo } from "../web/src/i18n/adopt-ko.ts";
import {
  adoptEntry,
  clearAdopt,
  requestAdopt as requestStoredAdopt,
  type AdoptRequest,
  type AdoptState,
} from "../web/src/lib/adopt-store.ts";
import {
  adoptBody,
  adoptEstimate,
  adoptableCuts,
  adoptSummary,
  adoptWarnings,
  adoptedSpan,
  changedCuts,
  rowChangedCuts,
} from "../web/src/lib/adopt.ts";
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

const cut = (shot: string, number: number, scene: number, start: number, end: number) => ({
  shot,
  number,
  scene,
  start,
  end,
  seconds: Number((end - start).toFixed(2)),
});

const preview = (fields: Partial<AdoptionPreview> = {}): AdoptionPreview => ({
  revision: "rev",
  cuts: [],
  blocked: [],
  shift: 0,
  moved: [],
  touched: [],
  sound: false,
  ...fields,
});

const shots = [{ id: "s1" }, { id: "s2" }, { id: "s3" }];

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

const at = (minute: number, second = 0) =>
  `2026-01-01T00:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`;

function productionRun(minutes: number, options: { status?: string; adopt?: boolean } = {}) {
  const creative =
    options.adopt === true
      ? { kind: "produce", adopt: { shots: ["s1"], revision: "rev" } }
      : { kind: "produce" };

  return {
    creative,
    run: {
      status: options.status ?? "done",
      startedAt: at(0),
      finishedAt: at(minutes),
    },
  };
}

describe("adopting selected cuts", () => {
  test("a selection is adoptable when at least one selected cut plays in the live film", () => {
    const live = film("s1", "s2");

    expect(Option.getOrUndefined(adoptableCuts(shots, { selected: [1, 2] }, live))).toEqual([
      "s1",
      "s2",
    ]);
    expect(Option.getOrUndefined(adoptableCuts(shots, { selected: [1, 3] }, live))).toEqual([
      "s1",
      "s3",
    ]);
  });

  test("a selection none of whose cuts are in the film hides the action", () => {
    expect(
      Option.getOrUndefined(adoptableCuts(shots, { selected: [3] }, film("s1", "s2"))),
    ).toBeUndefined();
    expect(
      Option.getOrUndefined(adoptableCuts(shots, { selected: [1] }, undefined)),
    ).toBeUndefined();
    expect(Option.getOrUndefined(adoptableCuts(shots, undefined, film("s1")))).toBeUndefined();
    expect(
      Option.getOrUndefined(adoptableCuts(shots, { selected: [4] }, film("s1"))),
    ).toBeUndefined();
    expect(
      Option.getOrUndefined(adoptableCuts([{ id: "s1" }, {}], { selected: [1, 2] }, film("s1"))),
    ).toBeUndefined();
  });

  test("the summary names the cuts, the film scenes and the time span they replace", () => {
    const picked = preview({
      cuts: [cut("s1", 1, 1, 0, 1.5), cut("s2", 2, 2, 1.5, 4)],
    });

    expect(adoptSummary(picked, adoptKo)).toBe("1–2번 컷 → 영상 1–2번 장면 (0:00–0:04)");
    expect(adoptSummary(picked, adoptEn)).toBe("Cuts 1–2 → film scenes 1–2 (0:00–0:04)");
  });

  test("warnings spell out a longer opening, stationary sound and scenes changed in the video", () => {
    const picked = preview({
      cuts: [cut("s1", 1, 1, 0, 2), cut("s2", 2, 2, 2, 4)],
      shift: 1.5,
      moved: [3, 4, 5, 6, 7],
      touched: ["s2"],
      sound: true,
    });

    expect(adoptWarnings(picked, adoptKo)).toEqual([
      "도입부가 1.5초 길어져 3–7번 장면이 1.5초 늦게 시작해요",
      "음악과 소리는 지금 자리에 그대로 있어요",
      "2번 장면은 이 줄을 만든 뒤 영상에서 바뀌었어요. 적용하면 그 변경을 이 안으로 바꿔요.",
    ]);
    expect(adoptWarnings(picked, adoptEn)).toEqual([
      "The opening gets 1.5s longer, so scenes 3–7 start 1.5s later.",
      "Music and sound stay where they are.",
      "Scene 2 changed in the video after this row was made. Applying replaces that change with this one.",
    ]);
  });

  test("a shorter middle cut moves later scenes earlier and says nothing about sound when silent", () => {
    const picked = preview({
      cuts: [cut("s2", 2, 2, 1, 3)],
      shift: -1.25,
      moved: [3],
    });

    expect(adoptWarnings(picked, adoptKo)).toEqual([
      "영상이 1.25초 짧아져 3번 장면이 1.25초 빨리 시작해요",
    ]);
  });

  test("no shift warns only about the changed scene and the touched warning uses the film scene number", () => {
    const picked = preview({
      cuts: [cut("s1", 1, 2, 0, 2)],
      touched: ["s1"],
      sound: true,
    });

    expect(adoptWarnings(picked, adoptKo)).toEqual([
      "2번 장면은 이 줄을 만든 뒤 영상에서 바뀌었어요. 적용하면 그 변경을 이 안으로 바꿔요.",
    ]);
  });

  test("blocked cuts say why they cannot be applied", () => {
    const picked = preview({
      blocked: [
        { shot: "s4", number: 4, reason: "missing" },
        { shot: "s5", number: 5, reason: "pieces" },
      ],
    });

    expect(adoptWarnings(picked, adoptKo)).toEqual([
      "4번 컷은 영상에서 찾을 수 없어요. 컷을 다시 골라 주세요.",
      "5번 컷은 영상에서 여러 조각으로 나뉘어 있어요. 컷을 다시 골라 주세요.",
    ]);
    expect(adoptWarnings(picked, adoptEn)).toEqual([
      "Cut 4 isn't in the video. Pick the cuts again.",
      "Cut 5 plays in several pieces in the video. Pick the cuts again.",
    ]);

    const several = preview({
      blocked: [
        { shot: "s2", number: 2, reason: "missing" },
        { shot: "s5", number: 5, reason: "missing" },
      ],
    });

    expect(adoptWarnings(several, adoptKo)).toEqual([
      "2, 5번 컷은 영상에서 찾을 수 없어요. 컷을 다시 골라 주세요.",
    ]);
    expect(adoptWarnings(several, adoptEn)).toEqual([
      "Cuts 2, 5 aren't in the video. Pick the cuts again.",
    ]);
  });

  test("a shift that rounds to zero warns neither about length nor sound", () => {
    const picked = preview({
      cuts: [cut("s1", 1, 1, 0, 2)],
      shift: -0.00333,
      moved: [],
      sound: true,
    });

    expect(adoptWarnings(picked, adoptKo)).toEqual([]);
    expect(adoptWarnings(picked, adoptEn)).toEqual([]);
  });

  test("a net-zero shift still warns which scenes start at another time and that sound stays", () => {
    const picked = preview({
      cuts: [cut("s1", 1, 1, 0, 2)],
      shift: 0,
      moved: [3, 4],
      sound: true,
    });

    expect(adoptWarnings(picked, adoptKo)).toEqual([
      "3–4번 장면은 시작 시간이 바뀌어요",
      "음악과 소리는 지금 자리에 그대로 있어요",
    ]);
    expect(adoptWarnings(picked, adoptEn)).toEqual([
      "Scenes 3–4 start at a different time.",
      "Music and sound stay where they are.",
    ]);
  });

  test("the chat request names the selected cut numbers in plan order", () => {
    expect(adoptBody(shots, ["s2", "s1"], adoptKo)).toBe("선택한 컷만 영상에 적용: 1–2번 컷");
    expect(adoptBody(shots, ["s1", "s3"], adoptEn)).toBe(
      "Apply only the selected cuts to the video: cuts 1, 3",
    );
  });
});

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

const pendingPreview = () => new Promise<AdoptionPreview>(() => {});

describe("the adopt flow store across a remount", () => {
  const request: AdoptRequest = {
    key: "prompt-key",
    source: "prompt",
    base: "v1",
    shots: ["s1"],
    plan: concept([lineShot("s1", "new")]),
  };

  test("an entry held by a render survives the old tree's last unsubscribe", () => {
    const itemId = "item-remount";
    const entry = adoptEntry(itemId);
    const first = entry.subscribe(() => {});

    first();

    const received: Array<AdoptState | undefined> = [];
    const second = entry.subscribe(() => received.push(entry.snapshot()));

    requestStoredAdopt(itemId, request, pendingPreview);

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ key: "prompt-key", loading: true });
    expect(entry.snapshot()).toMatchObject({ key: "prompt-key", loading: true });

    second();
    clearAdopt(itemId);
  });

  test("a late subscribe re-registers an entry the map no longer holds", () => {
    const itemId = "item-late";
    const entry = adoptEntry(itemId);

    clearAdopt(itemId);
    const received: Array<AdoptState | undefined> = [];
    const stop = entry.subscribe(() => received.push(entry.snapshot()));

    requestStoredAdopt(itemId, request, pendingPreview);

    expect(received).toHaveLength(1);
    expect(entry.snapshot()).toMatchObject({ key: "prompt-key", loading: true });

    stop();
    clearAdopt(itemId);
  });
});

describe("how long applying to the video takes", () => {
  test("takes the median of this item's finished production runs", () => {
    const entries = [
      productionRun(2),
      productionRun(10),
      productionRun(4),
      productionRun(1, { status: "failed" }),
      { creative: { kind: "produce" }, run: { status: "done", startedAt: at(0) } },
      { creative: { kind: "board" }, run: { status: "done", startedAt: at(0), finishedAt: at(9) } },
    ];

    expect(Option.getOrUndefined(adoptEstimate(entries))).toBe(4);
  });

  test("prefers finished runs that applied cuts to the video", () => {
    const entries = [
      productionRun(20),
      productionRun(2, { adopt: true }),
      productionRun(4, { adopt: true }),
    ];

    expect(Option.getOrUndefined(adoptEstimate(entries))).toBe(3);
  });

  test("rounds to whole minutes, at least one, and has no number without a finished run", () => {
    const entries = [
      {
        creative: { kind: "produce" },
        run: { status: "done", startedAt: at(0), finishedAt: at(0, 12) },
      },
      {
        creative: { kind: "produce" },
        run: { status: "done", startedAt: at(0), finishedAt: at(0, 36) },
      },
    ];

    expect(Option.getOrUndefined(adoptEstimate(entries))).toBe(1);
    expect(Option.getOrUndefined(adoptEstimate([]))).toBeUndefined();
    expect(
      Option.getOrUndefined(adoptEstimate([productionRun(3, { status: "stopped" })])),
    ).toBeUndefined();
  });
});
