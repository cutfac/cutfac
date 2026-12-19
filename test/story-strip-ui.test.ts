import { describe, expect, test } from "bun:test";

import { stripSegmentLabel } from "../web/src/components/editor/story-strip-labels.ts";
import { stripEn } from "../web/src/i18n/strip-en.ts";
import { stripKo } from "../web/src/i18n/strip-ko.ts";
import { cutMap, type CutMapSegment } from "../web/src/lib/cut-map.ts";
import { plan, scene, shot, video } from "./cutFixtures.ts";

const storyboard = {
  ...plan("s1", "s2", "s3", "s4", "s5", "s6", "s7"),
  shots: [3, 3, 3, 2, 3, 3, 1].map((seconds, index) => ({
    ...shot(`s${index + 1}`),
    seconds,
  })),
};

const film = video([
  scene("s1", 90),
  scene("s2", 90),
  scene("s3-a", 45, { id: "s3", from: 0, until: 45 }),
  scene("insert-title", 30),
  scene("s3-b", 45, { id: "s3", from: 45, until: 90 }),
  scene("s4", 60),
  scene("s5", 90),
  scene("s6", 90),
  scene("s7", 30),
]);

function stripLabels(t: typeof stripEn) {
  const { segments } = cutMap(film, storyboard);

  return segments.flatMap((_, index) => {
    const item = stripSegmentLabel(segments, index, t);

    return item === undefined ? [] : [item];
  });
}

describe("story strip items", () => {
  test("the two pieces of a split cut carry their piece number instead of the same label", () => {
    expect(stripLabels(stripKo).map((item) => item.label)).toEqual([
      "1",
      "2",
      "3 · 조각 1/2",
      "3 · 조각 2/2",
      "4",
      "5",
      "6",
      "7",
    ]);
    expect(stripLabels(stripEn).map((item) => item.label)).toEqual([
      "1",
      "2",
      "3 · piece 1/2",
      "3 · piece 2/2",
      "4",
      "5",
      "6",
      "7",
    ]);
  });

  test("a split cut's accessible name keeps the changed-in-video meaning beside the piece number", () => {
    expect(stripLabels(stripKo).map((item) => item.ariaLabel)).toEqual([
      "1",
      "2",
      "3 · 영상에서 바뀜 · 조각 1/2",
      "3 · 영상에서 바뀜 · 조각 2/2",
      "4",
      "5",
      "6",
      "7",
    ]);
    expect(stripLabels(stripEn).map((item) => item.ariaLabel)).toEqual([
      "1",
      "2",
      "3 · Changed in video · piece 1/2",
      "3 · Changed in video · piece 2/2",
      "4",
      "5",
      "6",
      "7",
    ]);
  });

  test("a changed cut that plays as one segment keeps the changed wording", () => {
    const segments: CutMapSegment[] = [
      { kind: "changed", from: 0, until: 1, number: 3, shot: shot("s3") },
    ];

    const korean = stripSegmentLabel(segments, 0, stripKo);
    const english = stripSegmentLabel(segments, 0, stripEn);

    expect(korean).toMatchObject({ label: "3 · 영상에서 바뀜", ariaLabel: "3 · 영상에서 바뀜" });
    expect(english).toMatchObject({
      label: "3 · Changed in video",
      ariaLabel: "3 · Changed in video",
    });
    expect(korean?.title.startsWith("영상에서 바뀜\n")).toBeTrue();
    expect(english?.title.startsWith("Changed in video\n")).toBeTrue();
  });

  test("every strip item's hover title says shift-click selects several cuts", () => {
    for (const item of stripLabels(stripKo))
      expect(item.title.endsWith(`\n${stripKo.multiSelectHint}`)).toBeTrue();

    for (const item of stripLabels(stripEn))
      expect(item.title.endsWith(`\n${stripEn.multiSelectHint}`)).toBeTrue();

    const [firstPiece, secondPiece] = stripLabels(stripKo).filter((item) =>
      item.label.startsWith("3"),
    );

    expect(firstPiece?.title).toContain("영상에서 바뀜 · 조각 1/2");
    expect(secondPiece?.title).toContain("영상에서 바뀜 · 조각 2/2");
  });

  test("a cut's hover title starts with its purpose when it has both purpose and line", () => {
    const segments: CutMapSegment[] = [
      {
        kind: "cut",
        from: 0,
        until: 1,
        number: 1,
        shot: { ...shot("s1"), purpose: "Opening", line: "Hello" },
      },
    ];

    expect(
      stripSegmentLabel(segments, 0, stripEn)?.title.startsWith("Opening\nHello\n"),
    ).toBeTrue();
  });
});
