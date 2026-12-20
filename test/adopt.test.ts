import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { AdoptionPreview } from "../src/core/adoptionSchema.ts";
import type { Composition } from "../src/core/composition.ts";
import { adoptEn } from "../web/src/i18n/adopt-en.ts";
import { adoptKo } from "../web/src/i18n/adopt-ko.ts";
import {
  adoptBody,
  adoptEstimate,
  adoptableCuts,
  adoptSummary,
  adoptWarnings,
} from "../web/src/lib/adopt.ts";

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
