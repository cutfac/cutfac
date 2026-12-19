import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import { sliceClip, retimeClip } from "../src/core/clipSlice.ts";
import { defineVideo, type Composition, type Scene } from "../src/core/composition.ts";
import type { HistoryDoc, MediaChange, MediaVersion } from "../src/core/historySchema.ts";
import type { Concept, Shot } from "../src/core/storyboard.ts";
import { frameInFilm } from "../src/core/styleFrameCheck.ts";
import type { Feedback } from "../web/src/api.ts";
import { stripEn } from "../web/src/i18n/strip-en.ts";
import { stripKo } from "../web/src/i18n/strip-ko.ts";
import {
  canExtend,
  cutMap,
  cutsBetween,
  extendRange,
  frameTime,
  pieceOf,
  productionFor,
  type CutMapSegment,
} from "../web/src/lib/cut-map.ts";
import { readSessions } from "../web/src/lib/editor-snapshot.ts";
import {
  cutRef,
  describeRequestTarget,
  describeTarget,
  NO_TARGET,
  withRange,
  withRegion,
} from "../web/src/lib/target.ts";

const shot = (id: string): Shot => ({
  id,
  seconds: 1,
  sketch: "🌱",
  visual: `Shot ${id}`,
  line: "",
  purpose: "Beat",
});

const plan = (...ids: string[]): Concept => ({
  title: "Plan",
  why: "Test",
  shots: ids.map((id) => shot(id)),
});

const scene = (id: string, frames = 30, clip?: Scene["clip"]): Scene => {
  const base: Scene = { id, frames, background: "#000000", layers: [] };

  return clip === undefined ? base : { ...base, clip };
};

const production = (id: string, ids: readonly string[]): Feedback => ({
  id,
  at: "2026-01-01T00:00:00.000Z",
  author: "me",
  body: "Make",
  status: "open",
  creative: { kind: "produce", plan: plan(...ids) },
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

const restoredVersion = (id: string, source: string): MediaVersion => ({
  id,
  media: "Output.mp4",
  file: "History/shared.mp4",
  at: "2026-01-01T00:00:00.000Z",
  size: 1,
  cause: "version",
  source,
});

const editedVersion = (id: string): MediaVersion => ({
  ...videoVersion(id),
  cause: "edit",
});

const revisionVersion = (
  id: string,
  cause: NonNullable<MediaVersion["cause"]>,
  revision: string,
  feedbackId?: string,
): MediaVersion => {
  const version: MediaVersion = {
    id,
    media: "Output.mp4",
    file: `history/compositions/revisions/${revision}.json`,
    revision,
    at: "2026-01-01T00:00:00.000Z",
    size: 1,
    cause,
  };

  return feedbackId === undefined ? version : { ...version, feedbackId };
};

const restoredRevision = (id: string, revision: string, source: string): MediaVersion => ({
  ...revisionVersion(id, "version", revision),
  source,
});

const mediaChange = (
  id: string,
  from: string,
  to: string,
  cause: MediaChange["cause"],
  feedbackId?: string,
): MediaChange => {
  const change: MediaChange = {
    kind: "media",
    id,
    at: "2026-01-01T00:00:00.000Z",
    media: "Output.mp4",
    from,
    to,
    cause,
  };

  return feedbackId === undefined ? change : { ...change, feedbackId };
};

const historyDoc = (
  versions: readonly MediaVersion[],
  head: string,
  entries: readonly MediaChange[] = [],
  cursor = entries.length,
): HistoryDoc => ({
  cursor,
  entries: [...entries],
  versions,
  heads: { "Output.mp4": { version: head, size: 1, mtime: 1 } },
});

const brief = (segments: readonly CutMapSegment[]) =>
  segments.map((segment) =>
    segment.kind === "extra"
      ? { kind: segment.kind }
      : { kind: segment.kind, from: segment.from, until: segment.until, number: segment.number },
  );

const video = (scenes: readonly Scene[]): Composition =>
  defineVideo({
    version: 1,
    output: "Output.mp4",
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    scenes: [...scenes],
  });

const boxAt = (time: string) => `box at ${time}`;

const cutEn = (cut: { number: number }) => stripEn.cutLabel(cut.number);

const cutKo = (cut: { number: number }) => stripKo.cutLabel(cut.number);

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

  test("productionFor prefers the production whose history made the film", () => {
    const film = video([scene("a", 30)]);

    const older: Feedback = {
      id: "older",
      at: "2026-01-01T00:00:00.000Z",
      author: "me",
      body: "Make",
      status: "open",
      creative: { kind: "produce", plan: plan("a") },
    };

    const newer: Feedback = {
      ...older,
      id: "newer",
      at: "2026-01-02T00:00:00.000Z",
    };

    const history = historyDoc(
      [
        {
          id: "v1",
          media: "Output.mp4",
          file: "History/output-1.mp4",
          at: "2026-01-01T00:00:00.000Z",
          size: 1,
          feedbackId: "older",
        },
      ],
      "v1",
    );

    expect(Option.getOrThrow(productionFor([older], history, film)).feedback.id).toBe("older");
    expect(Option.getOrThrow(productionFor([older, newer], history, film)).feedback.id).toBe(
      "older",
    );
    expect(Option.getOrThrow(productionFor([newer], history, film)).feedback.id).toBe("newer");
  });

  test("productionFor keeps a production whose planned cuts are all gone when it made the film", () => {
    const film = video([scene("extra", 30)]);
    const p1 = production("p1", ["a", "b"]);
    const history = historyDoc([videoVersion("v1", "p1")], "v1");
    const found = Option.getOrThrow(productionFor([p1], history, film));

    expect(found.feedback.id).toBe("p1");
    expect(cutMap(film, found.plan).missing.map((entry) => entry.number)).toEqual([1, 2]);
  });

  test("productionFor keeps the production that made the film when the head is not a production's version", () => {
    const film = video([scene("a", 30), scene("b", 30)]);
    const p1 = production("p1", ["a", "b"]);
    const p2 = production("p2", ["a", "b", "c"]);
    const history = historyDoc([videoVersion("v1", "p1"), editedVersion("v2")], "v2");

    expect(Option.getOrThrow(productionFor([p1, p2], history, film)).feedback.id).toBe("p1");
  });

  test("productionFor follows the head's lineage past a production whose version was undone", () => {
    const film = video([scene("a", 30), scene("b", 30)]);
    const p1 = production("p1", ["a", "b"]);
    const p2 = production("p2", ["a", "b", "c"]);

    const versions = [
      revisionVersion("v0", "original", "r0"),
      revisionVersion("v1", "edit", "r1", "p1"),
      revisionVersion("v2", "edit", "r2", "r1"),
      revisionVersion("v3", "edit", "r3", "p2"),
    ];

    const edits = [
      mediaChange("e0", "v0", "v1", "edit", "p1"),
      mediaChange("e1", "v1", "v2", "edit", "r1"),
      mediaChange("e2", "v2", "v3", "edit", "p2"),
    ];

    const undone = historyDoc(versions, "v2", edits, 2);

    const restored = historyDoc(
      [...versions, restoredRevision("v4", "r2", "v2")],
      "v4",
      [...edits, mediaChange("e3", "v3", "v4", "version")],
      edits.length + 1,
    );

    expect({
      undone: Option.getOrThrow(productionFor([p1, p2], undone, film)).feedback.id,
      restored: Option.getOrThrow(productionFor([p1, p2], restored, film)).feedback.id,
    }).toEqual({ undone: "p1", restored: "p1" });
  });

  test("productionFor follows the revision a restore-before reverted to", () => {
    const film = video([scene("a", 30), scene("b", 30)]);
    const p1 = production("p1", ["a", "b"]);
    const p2 = production("p2", ["a", "b", "c"]);
    const base = revisionVersion("v0", "original", "r0");

    const direct = historyDoc(
      [
        base,
        revisionVersion("v1", "edit", "r1", "p1"),
        revisionVersion("v2", "edit", "r2", "p2"),
        revisionVersion("v3", "restore", "r1", "p2"),
      ],
      "v3",
      [
        mediaChange("e1", "v0", "v1", "edit", "p1"),
        mediaChange("e2", "v1", "v2", "edit", "p2"),
        mediaChange("e3", "v2", "v3", "restore", "p2"),
      ],
    );

    const branch = historyDoc(
      [
        base,
        revisionVersion("v1", "edit", "r1", "p1"),
        revisionVersion("v2", "edit", "r2", "r1"),
        revisionVersion("v3", "edit", "r3", "p2"),
        revisionVersion("v4", "restore", "r1", "r1"),
      ],
      "v4",
      [
        mediaChange("e1", "v0", "v1", "edit", "p1"),
        mediaChange("e2", "v1", "v3", "edit", "p2"),
        mediaChange("e3", "v3", "v4", "restore", "r1"),
      ],
    );

    expect({
      direct: Option.getOrThrow(productionFor([p1, p2], direct, film)).feedback.id,
      branch: Option.getOrThrow(productionFor([p1, p2], branch, film)).feedback.id,
    }).toEqual({ direct: "p1", branch: "p1" });
  });

  test("productionFor prefers the production covering more of the film over a newer overlapping one", () => {
    const film = video([scene("a", 30), scene("b", 30)]);
    const p1 = production("p1", ["a", "b"]);
    const p2 = production("p2", ["b", "c"]);
    const history = historyDoc([videoVersion("v1", "p1"), videoVersion("v2", "p2")], "v2");

    expect(Option.getOrThrow(productionFor([p1, p2], history, film)).feedback.id).toBe("p1");
  });

  test("productionFor picks a production composed for the film before its render lands", () => {
    const film = video([scene("b", 30), scene("c", 30)]);
    const p1 = production("p1", ["a", "b"]);
    const p2 = production("p2", ["b", "c"]);
    const history = historyDoc([videoVersion("v1", "p1")], "v1");

    expect(Option.getOrThrow(productionFor([p1, p2], history, film)).feedback.id).toBe("p2");
  });

  test("productionFor breaks a coverage tie by the production behind the restored head", () => {
    const film = video([scene("a", 30)]);
    const p1 = production("p1", ["a", "b"]);
    const p2 = production("p2", ["a", "c"]);

    const history = historyDoc(
      [videoVersion("v1", "p1"), videoVersion("v2", "p2"), restoredVersion("v3", "v1")],
      "v3",
    );

    expect(Option.getOrThrow(productionFor([p1, p2], history, film)).feedback.id).toBe("p1");
  });
});

test("a selected cut survives the editor session snapshot", () => {
  const cut = { production: "prod", shot: "a", number: 1, start: 0, end: 2 };

  const json = JSON.stringify({
    version: 1,
    workspace: "/work",
    items: [
      {
        id: "news",
        time: 0,
        muted: false,
        target: { start: 0, end: 2, cut },
        loop: true,
        tab: "chat",
        message: "",
        versions: 1,
        boxMessage: "",
        boxVersions: 1,
        attachments: [],
        boxAttachments: [],
        history: false,
      },
    ],
  });

  expect(readSessions("/work", json)[0]?.target).toEqual({ start: 0, end: 2, cut });
});

test("a target chip names the selected cut before its range", () => {
  const cut = { production: "prod", shot: "a", number: 5, start: 11, end: 14 };
  const target = { start: 11, end: 14, cut };

  expect(describeTarget(target, boxAt, cutEn)).toBe("Cut 5 · 0:11.0–0:14.0");
  expect(describeTarget(target, boxAt, cutKo)).toBe("5번 컷 · 0:11.0–0:14.0");
  expect(describeTarget({ start: 11.5, end: 14, cut }, boxAt, cutEn)).toBe("0:11.5–0:14.0");
  expect(
    describeRequestTarget(
      { start: 11, end: 14 },
      { production: "prod", shot: "a", number: 5 },
      boxAt,
      cutKo,
    ),
  ).toBe("5번 컷 · 0:11.0–0:14.0");

  const range = {
    production: "prod",
    shot: "a",
    number: 2,
    rest: [{ shot: "b", number: 3 }],
    start: 0,
    end: 4,
  };

  const piece = {
    production: "prod",
    shot: "c",
    number: 3,
    piece: { index: 1, count: 2 },
  };

  expect(describeTarget({ start: 0, end: 4, cut: range }, boxAt, stripKo.cutsLabel)).toBe(
    "2–3번 컷 · 0:00.0–0:04.0",
  );
  expect(describeRequestTarget({ start: 5, end: 6 }, piece, boxAt, stripKo.cutsLabel)).toBe(
    "3번 컷 · 조각 1/2 · 0:05.0–0:06.0",
  );
});

test("a request names the cut only while the target still spans the cut", () => {
  const cut = { production: "prod", shot: "a", number: 1, start: 0, end: 2 };
  const target = { start: 0, end: 2, cut };

  expect(cutRef(target)).toEqual(Option.some({ production: "prod", shot: "a", number: 1 }));
  expect(cutRef({ start: 0.5, end: 2, cut })).toEqual(Option.none());
  expect(cutRef(withRange(target, 0.5, 2, 30))).toEqual(Option.none());
  expect(cutRef(withRegion(target, { x: 0.1, y: 0.1, w: 0.2, h: 0.2, at: 1 }))).toEqual(
    Option.some({ production: "prod", shot: "a", number: 1 }),
  );
  expect(cutRef(NO_TARGET)).toEqual(Option.none());
});
