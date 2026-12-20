import { describe, expect, test } from "bun:test";

import type { Composition } from "../src/core/composition.ts";
import type { HistoryDoc, MediaVersion } from "../src/core/historySchema.ts";
import type { Feedback } from "../web/src/api.ts";
import { composerEn } from "../web/src/i18n/composer-en.tsx";
import { composerKo } from "../web/src/i18n/composer-ko.tsx";
import { cutTimeLabels, planFilm, shotPlaces } from "../web/src/lib/plan-time.ts";
import { plan, scene, shot, video } from "./cutFixtures.ts";

const production = (id: string, concept: ReturnType<typeof plan>): Feedback => ({
  id,
  at: "2026-01-01T00:00:00.000Z",
  author: "me",
  body: "Make",
  status: "open",
  creative: { kind: "produce", plan: concept },
});

const videoVersion = (id: string, feedbackId: string): MediaVersion => ({
  id,
  media: "Output.mp4",
  file: `History/${id}.mp4`,
  at: "2026-01-01T00:00:00.000Z",
  size: 1,
  feedbackId,
});

const historyDoc = (versions: readonly MediaVersion[], head: string): HistoryDoc => ({
  cursor: 0,
  entries: [],
  versions,
  heads: { "Output.mp4": { version: head, size: 1, mtime: 1 } },
});

const first = plan("a", "b");

const feedback = [production("p1", first)];

const history = historyDoc([videoVersion("v1", "p1")], "v1");

const placed = (
  film: Composition | undefined,
  feedbacks: readonly Feedback[],
  versions: HistoryDoc,
  concept: ReturnType<typeof plan>,
  index: number,
) => shotPlaces(planFilm(film, feedbacks, versions, concept), concept.shots[index]!);

describe("plan-time film spans", () => {
  test("maps a planned cut to its span in the video that made the plan", () => {
    const film = video([scene("a", 90), scene("b", 90)]);
    const places = placed(film, feedback, history, first, 1);

    expect(places).toEqual({ kind: "one", start: 3, end: 6 });
    expect(planFilm(film, feedback, history, { ...first, shots: [...first.shots] })).toBe(film);
    expect(cutTimeLabels(places, 1, 2, composerEn.story)).toEqual({
      label: "1s · plan 0:01–0:02",
      compact: "1s · 0:01–0:02",
      title: "Video 0:03.0–0:06.0",
    });
  });

  test("lists each piece's film span when a cut plays in several parts", () => {
    const split = plan("a", "s3");

    const film = video([
      scene("a", 30),
      scene("s3-a", 45, { id: "s3", from: 0, until: 45 }),
      scene("insert", 30),
      scene("s3-b", 45, { id: "s3", from: 45, until: 90 }),
    ]);

    const places = placed(film, [production("p1", split)], history, split, 1);

    expect(places).toEqual({
      kind: "pieces",
      pieces: [
        { index: 1, count: 2, start: 1, end: 2.5 },
        { index: 2, count: 2, start: 3.5, end: 5 },
      ],
    });
    expect(cutTimeLabels(places, 1, 3, composerEn.story)).toEqual({
      label: "2s · plan 0:01–0:03",
      compact: "2s · 0:01–0:03",
      title: "Video 0:01.0–0:02.5 · piece 1/2\nVideo 0:03.5–0:05.0 · piece 2/2",
    });
    expect(cutTimeLabels(places, 1, 3, composerKo.story).title).toBe(
      "영상 0:01.0–0:02.5 · 조각 1/2\n영상 0:03.5–0:05.0 · 조각 2/2",
    );
  });

  test("leaves a cut missing from the video, or without an id, with its planned time", () => {
    const concept = plan("a", "gone");
    const film = video([scene("a", 90)]);
    const places = placed(film, [production("p1", concept)], history, concept, 1);

    expect(places).toEqual({ kind: "none" });
    expect(cutTimeLabels(places, 1, 3, composerEn.story)).toEqual({
      label: "2s · plan 0:01–0:03",
      compact: "2s · 0:01–0:03",
      title: "Time set in the plan",
    });
    expect(cutTimeLabels(places, 1, 3, composerKo.story)).toEqual({
      label: "2초 · 계획 0:01–0:03",
      compact: "2초 · 0:01–0:03",
      title: "기획에서 정한 시간이에요",
    });
    const anonymous = { seconds: 1, sketch: "🌱", visual: "Shot", line: "", purpose: "Beat" };

    expect(shotPlaces(film, anonymous)).toEqual({ kind: "none" });
  });

  test("never borrows the film time for another plan version", () => {
    const film = video([scene("a", 90), scene("b", 90)]);

    const retimed: ReturnType<typeof plan> = {
      ...first,
      shots: first.shots.map((entry) => ({ ...entry, seconds: entry.seconds + 1 })),
    };

    expect(planFilm(film, feedback, history, retimed)).toBeUndefined();
    expect(placed(film, feedback, history, retimed, 0)).toEqual({ kind: "none" });
    expect(
      cutTimeLabels(placed(film, feedback, history, retimed, 0), 0, 2, composerEn.story),
    ).toEqual({
      label: "2s · plan 0:00–0:02",
      compact: "2s · 0:00–0:02",
      title: "Time set in the plan",
    });
  });

  test("has no film time without a film", () => {
    const places = placed(undefined, feedback, history, first, 0);

    expect(places).toEqual({ kind: "none" });
    expect(cutTimeLabels(places, 0, 1, composerEn.story)).toEqual({
      label: "1s · plan 0:00–0:01",
      compact: "1s · 0:00–0:01",
      title: "Time set in the plan",
    });
  });

  test("names a single cut's film span in both languages", () => {
    const places = shotPlaces(video([scene("a", 270), scene("b", 30)]), shot("b"));

    expect(cutTimeLabels(places, 1, 2, composerEn.story)).toEqual({
      label: "1s · plan 0:01–0:02",
      compact: "1s · 0:01–0:02",
      title: "Video 0:09.0–0:10.0",
    });
    expect(cutTimeLabels(places, 1, 2, composerKo.story)).toEqual({
      label: "1초 · 계획 0:01–0:02",
      compact: "1초 · 0:01–0:02",
      title: "영상 0:09.0–0:10.0",
    });
  });

  test("shows a fractional cut's length and clock span in both languages", () => {
    expect(cutTimeLabels({ kind: "none" }, 2.5, 5, composerEn.story)).toEqual({
      label: "2.5s · plan 0:02.5–0:05",
      compact: "2.5s · 0:02.5–0:05",
      title: "Time set in the plan",
    });
    expect(cutTimeLabels({ kind: "none" }, 2.5, 5, composerKo.story)).toEqual({
      label: "2.5초 · 계획 0:02.5–0:05",
      compact: "2.5초 · 0:02.5–0:05",
      title: "기획에서 정한 시간이에요",
    });
  });

  test("shows a cut past one minute in clock time in both languages", () => {
    expect(cutTimeLabels({ kind: "none" }, 60, 63, composerEn.story)).toEqual({
      label: "3s · plan 1:00–1:03",
      compact: "3s · 1:00–1:03",
      title: "Time set in the plan",
    });
    expect(cutTimeLabels({ kind: "none" }, 60, 63, composerKo.story)).toEqual({
      label: "3초 · 계획 1:00–1:03",
      compact: "3초 · 1:00–1:03",
      title: "기획에서 정한 시간이에요",
    });
  });

  test("rounds length and clock span to the same tenths", () => {
    expect(cutTimeLabels({ kind: "none" }, 0, 0.95, composerEn.story)).toEqual({
      label: "1s · plan 0:00–0:01",
      compact: "1s · 0:00–0:01",
      title: "Time set in the plan",
    });
    expect(cutTimeLabels({ kind: "none" }, 0, 1.25, composerKo.story)).toEqual({
      label: "1.3초 · 계획 0:00–0:01.3",
      compact: "1.3초 · 0:00–0:01.3",
      title: "기획에서 정한 시간이에요",
    });
    expect(cutTimeLabels({ kind: "none" }, 0.04, 2.06, composerEn.story)).toEqual({
      label: "2.1s · plan 0:00–0:02.1",
      compact: "2.1s · 0:00–0:02.1",
      title: "Time set in the plan",
    });
  });

  test("clamps negative and non-finite plan times while typing", () => {
    expect(cutTimeLabels({ kind: "none" }, -1, 3, composerEn.story)).toEqual({
      label: "3s · plan 0:00–0:03",
      compact: "3s · 0:00–0:03",
      title: "Time set in the plan",
    });
    expect(cutTimeLabels({ kind: "none" }, 0, Number.NaN, composerKo.story)).toEqual({
      label: "0초 · 계획 0:00–0:00",
      compact: "0초 · 0:00–0:00",
      title: "기획에서 정한 시간이에요",
    });
    expect(cutTimeLabels({ kind: "none" }, 0, Number.POSITIVE_INFINITY, composerEn.story)).toEqual({
      label: "0s · plan 0:00–0:00",
      compact: "0s · 0:00–0:00",
      title: "Time set in the plan",
    });
  });
});
