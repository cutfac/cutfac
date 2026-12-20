import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import { retimeClip, sliceClip } from "../src/core/clipSlice.ts";
import { frameInFilm } from "../src/core/styleFrameCheck.ts";
import {
  anchorOf,
  canExtend,
  cutMap,
  cutPlaces,
  cutsBetween,
  extendRange,
  frameTime,
  pieceOf,
  type CutMapSegment,
} from "../web/src/lib/cut-map.ts";
import { plan, scene, video } from "./cutFixtures.ts";

const brief = (segments: readonly CutMapSegment[]) =>
  segments.map((segment) =>
    segment.kind === "extra"
      ? { kind: segment.kind }
      : { kind: segment.kind, from: segment.from, until: segment.until, number: segment.number },
  );

const turnScene = (id: string, from: number, frames = 30) =>
  scene(id, frames, { id: "turn", from, until: from + frames });

describe("cut map", () => {
  test("a contiguous cut maps to its span in the film", () => {
    const film = video([scene("a", 60)]);
    const map = cutMap(film, plan("a"));

    expect(brief(map.segments)).toEqual([{ kind: "cut", from: 0, until: 2, number: 1 }]);
    expect(map.missing).toEqual([]);
  });

  test("an adjacent split stays one cut instead of turning changed", () => {
    const source = scene("a", 60);
    const film = video([sliceClip(source, 0, 30, "a-left"), sliceClip(source, 30, 60, "a-right")]);
    const map = cutMap(film, plan("a"));

    expect(map.segments).toHaveLength(1);
    expect(map.segments[0]).toMatchObject({ kind: "cut", from: 0, until: 2, number: 1 });
  });

  test("adjacent duplicate scenes of the same clip are separate changed pieces", () => {
    const film = video([
      scene("a-one", 30, { id: "a", from: 0, until: 30 }),
      scene("a-two", 30, { id: "a", from: 0, until: 30 }),
    ]);

    const map = cutMap(film, plan("a"));

    expect(brief(map.segments)).toEqual([
      { kind: "changed", from: 0, until: 1, number: 1 },
      { kind: "changed", from: 1, until: 2, number: 1 },
    ]);
  });

  test("split halves reordered back to back are separate changed pieces, not one cut", () => {
    const source = scene("a", 60);

    const film = video([sliceClip(source, 30, 60, "a-late"), sliceClip(source, 0, 30, "a-early")]);

    const map = cutMap(film, plan("a"));

    expect(brief(map.segments)).toEqual([
      { kind: "changed", from: 0, until: 1, number: 1 },
      { kind: "changed", from: 1, until: 2, number: 1 },
    ]);
  });

  test("a split cut reordered across another shot becomes changed segments carrying its cut number", () => {
    const source = scene("a", 60);

    const film = video([
      sliceClip(source, 30, 60, "a-late"),
      scene("b", 30),
      sliceClip(source, 0, 30, "a-early"),
    ]);

    const map = cutMap(film, plan("a", "b"));

    expect(brief(map.segments)).toEqual([
      { kind: "changed", from: 0, until: 1, number: 1 },
      { kind: "cut", from: 1, until: 2, number: 2 },
      { kind: "changed", from: 2, until: 3, number: 1 },
    ]);
  });

  test("pieceOf numbers changed pieces among the same shot in film order and omits cuts and extras", () => {
    const source = scene("a", 60);

    const film = video([
      sliceClip(source, 30, 60, "a-late"),
      scene("b", 30),
      scene("extra", 30),
      sliceClip(source, 0, 30, "a-early"),
    ]);

    const { segments } = cutMap(film, plan("a", "b"));

    expect(segments.map((segment) => segment.kind)).toEqual(["changed", "cut", "extra", "changed"]);
    expect(pieceOf(segments, 0)).toEqual({ index: 1, count: 2 });
    expect(pieceOf(segments, 1)).toBeUndefined();
    expect(pieceOf(segments, 2)).toBeUndefined();
    expect(pieceOf(segments, 3)).toEqual({ index: 2, count: 2 });
  });

  test("cutsBetween spans extra footage and changed pieces, naming each cut once in film order", () => {
    const film = video([
      scene("a", 30),
      scene("loose", 30),
      scene("b-one", 30, { id: "b", from: 0, until: 30 }),
      scene("c", 30),
      scene("b-two", 30, { id: "b", from: 0, until: 30 }),
    ]);

    const { segments } = cutMap(film, plan("a", "b", "c"));

    const forward = cutsBetween(segments, 0, 2);

    expect(forward).toEqual({
      start: 0,
      end: 3,
      first: { shot: "a", number: 1 },
      rest: [{ shot: "b", number: 2 }],
    });
    expect(cutsBetween(segments, 2, 0)).toEqual(forward);
    expect(pieceOf(segments, 2)).toEqual({ index: 1, count: 2 });
    expect(cutsBetween(segments, 2, 2)).toEqual({
      start: 2,
      end: 3,
      first: { shot: "b", number: 2 },
    });
    expect(cutsBetween(segments, 2, 2)).not.toHaveProperty("rest");
  });

  test("canExtend follows chained shift clicks by anchor identity in both directions", () => {
    const film = video([scene("a", 30), scene("b", 30), scene("c", 30), scene("d", 30)]);

    const { segments } = cutMap(film, plan("a", "b", "c", "d"));
    const anchorB = { production: "prod", shot: "b", from: 1, until: 2 };
    const anchorC = { production: "prod", shot: "c", from: 2, until: 3 };

    const targetB = {
      start: 1,
      end: 2,
      cut: { production: "prod", shot: "b", number: 2, start: 1, end: 2 },
    };

    const targetBtoD = {
      start: 1,
      end: 4,
      cut: {
        production: "prod",
        shot: "b",
        number: 2,
        rest: [
          { shot: "c", number: 3 },
          { shot: "d", number: 4 },
        ],
        start: 1,
        end: 4,
      },
    };

    expect(canExtend(segments, anchorB, targetB)).toBeTrue();
    expect(extendRange(segments, anchorB, 3, targetB)).toEqual({
      start: 1,
      end: 4,
      first: { shot: "b", number: 2 },
      rest: [
        { shot: "c", number: 3 },
        { shot: "d", number: 4 },
      ],
    });
    expect(canExtend(segments, anchorB, targetBtoD)).toBeTrue();
    expect(extendRange(segments, anchorB, 2, targetBtoD)).toEqual({
      start: 1,
      end: 3,
      first: { shot: "b", number: 2 },
      rest: [{ shot: "c", number: 3 }],
    });

    const targetC = {
      start: 2,
      end: 3,
      cut: { production: "prod", shot: "c", number: 3, start: 2, end: 3 },
    };

    const targetAtoC = {
      start: 0,
      end: 3,
      cut: {
        production: "prod",
        shot: "a",
        number: 1,
        rest: [
          { shot: "b", number: 2 },
          { shot: "c", number: 3 },
        ],
        start: 0,
        end: 3,
      },
    };

    expect(canExtend(segments, anchorC, targetC)).toBeTrue();
    expect(extendRange(segments, anchorC, 0, targetC)).toEqual({
      start: 0,
      end: 3,
      first: { shot: "a", number: 1 },
      rest: [
        { shot: "b", number: 2 },
        { shot: "c", number: 3 },
      ],
    });
    expect(canExtend(segments, anchorC, targetAtoC)).toBeTrue();
    expect(extendRange(segments, anchorC, 3, targetAtoC)).toEqual({
      start: 2,
      end: 4,
      first: { shot: "c", number: 3 },
      rest: [{ shot: "d", number: 4 }],
    });
  });

  test("canExtend rejects a stale anchor after the film drops its segment", () => {
    const film = video([scene("a", 30), scene("d", 30)]);
    const { segments } = cutMap(film, plan("a", "d"));
    const anchor = { production: "prod", shot: "b", from: 1, until: 2 };

    const target = {
      start: 0,
      end: 2,
      cut: {
        production: "prod",
        shot: "a",
        number: 1,
        rest: [{ shot: "d", number: 2 }],
        start: 0,
        end: 2,
      },
    };

    expect(canExtend(segments, anchor, target)).toBeFalse();
    expect(extendRange(segments, anchor, 1, target)).toBeUndefined();
  });

  test("shift-click between two pieces of one split cut stays a plain piece click", () => {
    const film = video([
      scene("b-one", 30, { id: "b", from: 0, until: 30 }),
      scene("loose", 30),
      scene("b-two", 30, { id: "b", from: 0, until: 30 }),
    ]);

    const { segments } = cutMap(film, plan("b"));
    const anchor = { production: "prod", shot: "b", from: 0, until: 1 };

    const target = {
      start: 0,
      end: 1,
      cut: {
        production: "prod",
        shot: "b",
        number: 1,
        piece: { index: 1, count: 2 },
        start: 0,
        end: 1,
      },
    };

    expect(canExtend(segments, anchor, target)).toBeTrue();
    expect(cutsBetween(segments, 0, 2)).toEqual({
      start: 0,
      end: 3,
      first: { shot: "b", number: 1 },
    });
    expect(extendRange(segments, anchor, 2, target)).toBeUndefined();
    expect(pieceOf(segments, 2)).toEqual({ index: 2, count: 2 });
  });

  test("anchorOf restores the shift-click anchor from the selection after a remount", () => {
    const film = video([scene("a", 30), scene("b", 30), scene("c", 30), scene("d", 30)]);

    const { segments } = cutMap(film, plan("a", "b", "c", "d"));

    const targetB = {
      start: 1,
      end: 2,
      cut: { production: "prod", shot: "b", number: 2, start: 1, end: 2 },
    };

    const anchor = anchorOf(segments, targetB, "prod");

    expect(anchor).toEqual({ production: "prod", shot: "b", from: 1, until: 2 });
    expect(extendRange(segments, anchor, 0, targetB)).toEqual({
      start: 0,
      end: 2,
      first: { shot: "a", number: 1 },
      rest: [{ shot: "b", number: 2 }],
    });

    const range = {
      start: 1,
      end: 4,
      cut: {
        production: "prod",
        shot: "b",
        number: 2,
        rest: [
          { shot: "c", number: 3 },
          { shot: "d", number: 4 },
        ],
        start: 1,
        end: 4,
      },
    };

    const rangeAnchor = anchorOf(segments, range, "prod");

    expect(rangeAnchor).toEqual({ production: "prod", shot: "b", from: 1, until: 2 });
    expect(extendRange(segments, rangeAnchor, 0, range)).toEqual({
      start: 0,
      end: 2,
      first: { shot: "a", number: 1 },
      rest: [{ shot: "b", number: 2 }],
    });
  });

  test("anchorOf ignores a selection that is not a current cut target", () => {
    const film = video([scene("a", 30), scene("b", 30)]);
    const { segments } = cutMap(film, plan("a", "b"));

    const target = {
      start: 1,
      end: 2,
      cut: { production: "prod", shot: "b", number: 2, start: 1, end: 2 },
    };

    expect(anchorOf(segments, {}, "prod")).toBeUndefined();
    expect(anchorOf(segments, { ...target, lost: true }, "prod")).toBeUndefined();
    expect(anchorOf(segments, target, "other")).toBeUndefined();
    expect(anchorOf(segments, { ...target, start: 1.5 }, "prod")).toBeUndefined();
    expect(
      anchorOf(
        segments,
        {
          start: 0,
          end: 1,
          cut: { production: "prod", shot: "gone", number: 3, start: 0, end: 1 },
        },
        "prod",
      ),
    ).toBeUndefined();
  });

  test("anchorOf lands on the selected piece of a split cut", () => {
    const film = video([
      scene("b-one", 30, { id: "b", from: 0, until: 30 }),
      scene("b-two", 30, { id: "b", from: 0, until: 30 }),
    ]);

    const { segments } = cutMap(film, plan("b"));

    const target = {
      start: 1,
      end: 2,
      cut: {
        production: "prod",
        shot: "b",
        number: 1,
        piece: { index: 2, count: 2 },
        start: 1,
        end: 2,
      },
    };

    expect(anchorOf(segments, target, "prod")).toEqual({
      production: "prod",
      shot: "b",
      from: 1,
      until: 2,
    });
  });

  test("a deleted shot is reported missing instead of vanishing from the map", () => {
    const film = video([scene("a", 30)]);
    const map = cutMap(film, plan("a", "b"));

    expect(brief(map.segments)).toEqual([{ kind: "cut", from: 0, until: 1, number: 1 }]);
    expect(map.missing.map((entry) => [entry.number, entry.shot.id])).toEqual([[2, "b"]]);
  });

  test("a duplicated shot is reported as changed at each appearance", () => {
    const film = video([
      scene("a-one", 30, { id: "a", from: 0, until: 30 }),
      scene("b", 30),
      scene("a-two", 30, { id: "a", from: 30, until: 60 }),
    ]);

    const map = cutMap(film, plan("a", "b"));

    expect(brief(map.segments)).toEqual([
      { kind: "changed", from: 0, until: 1, number: 1 },
      { kind: "cut", from: 1, until: 2, number: 2 },
      { kind: "changed", from: 2, until: 3, number: 1 },
    ]);
  });

  test("frameTime lands on the film time frameInFilm checks across a split and a retime speed change", () => {
    const retimed = retimeClip(scene("a", 60), 2);

    const film = video([
      sliceClip(retimed, 0, 15, "a-left"),
      sliceClip(retimed, 15, 30, "a-right"),
    ]);

    for (const frame of [0, 1, 15, 29, 30, 45, 59]) {
      const placed = Option.getOrThrow(frameInFilm(film, "a", frame));
      expect(Option.getOrThrow(frameTime(film, "a", frame))).toBe(placed.seconds);
    }

    expect(Option.getOrThrow(frameTime(film, "a", 30))).toBe(0.5);
    expect(Option.getOrThrow(frameTime(film, "a", 45))).toBe(23 / 30);
    expect(Option.isNone(frameTime(film, "a", 60))).toBeTrue();
    expect(Option.isNone(frameTime(film, "missing", 0))).toBeTrue();
  });
});

describe("cut places", () => {
  test("a cut that plays whole is one span at its place in the film", () => {
    const source = scene("a", 60);
    const whole = video([scene("b", 30), source]);
    const retimed = video([scene("b", 30), retimeClip(source, 2)]);

    expect(cutPlaces(whole, "a")).toEqual({ kind: "one", start: 1, end: 3 });
    expect(cutPlaces(retimed, "a")).toEqual({ kind: "one", start: 1, end: 2 });
    expect(cutPlaces(whole, "b")).toEqual({ kind: "one", start: 0, end: 1 });
  });

  test("a split or duplicated cut lists each piece in film order with its times", () => {
    const source = scene("a", 60);

    const split = video([
      sliceClip(source, 30, 60, "a-late"),
      scene("b", 30),
      sliceClip(source, 0, 30, "a-early"),
    ]);

    const duplicate = video([
      scene("a-one", 30, { id: "a", from: 0, until: 30 }),
      scene("b", 30),
      scene("a-two", 30, { id: "a", from: 0, until: 30 }),
    ]);

    expect(cutPlaces(split, "a")).toEqual({
      kind: "pieces",
      pieces: [
        { index: 1, count: 2, start: 0, end: 1 },
        { index: 2, count: 2, start: 2, end: 3 },
      ],
    });
    expect(cutPlaces(duplicate, "a")).toEqual({
      kind: "pieces",
      pieces: [
        { index: 1, count: 2, start: 0, end: 1 },
        { index: 2, count: 2, start: 2, end: 3 },
      ],
    });
  });

  test("adjacent halves that continue in the source stay one span", () => {
    const source = scene("a", 60);

    const film = video([sliceClip(source, 0, 30, "a-left"), sliceClip(source, 30, 60, "a-right")]);

    expect(cutPlaces(film, "a")).toEqual({ kind: "one", start: 0, end: 2 });
  });

  test("adjacent runs that do not continue in the source stay separate pieces", () => {
    expect({
      swapped: cutPlaces(video([turnScene("late", 30), turnScene("early", 0)]), "turn").kind,
      duplicated: cutPlaces(video([turnScene("one", 0), turnScene("two", 0)]), "turn").kind,
      deleted: cutPlaces(video([turnScene("first", 0), turnScene("second", 45)]), "turn").kind,
    }).toEqual({ swapped: "pieces", duplicated: "pieces", deleted: "pieces" });
  });

  test("a cut no longer in the film has no place", () => {
    const film = video([scene("b", 30)]);

    expect(cutPlaces(film, "a")).toEqual({ kind: "none" });
  });
});
