import { expect, test } from "bun:test";

import { Schema } from "effect";

import {
  type ItemPointer,
  PointerObservation,
  PointerPart,
  pointerKey,
} from "../src/core/schema.ts";

const decodePart = Schema.decodeSync(PointerPart);

const decodePointer = Schema.decodeSync(
  Schema.Struct({
    kind: Schema.Literal("item"),
    item: Schema.Struct({ id: Schema.NonEmptyString, created: Schema.optional(Schema.String) }),
    part: Schema.optional(PointerPart),
  }),
);

test("a part decodes and encodes a range, a one-frame point, or a box", () => {
  const range = decodePart({
    key: "part_1-A",
    revision: "rev-1",
    timecode: 3,
    end: 5,
    region: { at: 4, x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
    frame: "token",
  });

  expect(Schema.encodeSync(PointerPart)(range)).toEqual({
    key: "part_1-A",
    revision: "rev-1",
    timecode: 3,
    end: 5,
    region: { at: 4, x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
    frame: "token",
  });
  expect(decodePart({ key: "one", revision: "rev-1", timecode: 4 })).toEqual({
    key: "one",
    revision: "rev-1",
    timecode: 4,
  });
  expect(
    decodePart({ key: "box", revision: "rev-1", region: { at: 4, x: 0, y: 0, w: 1, h: 1 } }),
  ).toEqual({
    key: "box",
    revision: "rev-1",
    region: { at: 4, x: 0, y: 0, w: 1, h: 1 },
  });
});

test("a part key must be 1–64 letters, digits, underscores or dashes", () => {
  for (const key of ["", "has space", "a/b", "a".repeat(65)]) {
    expect(() => decodePart({ key, revision: "rev-1", timecode: 1 })).toThrow();
  }

  expect(decodePart({ key: "a".repeat(64), revision: "rev-1", timecode: 1 }).key).toBe(
    "a".repeat(64),
  );
});

test("a part range must end after it starts", () => {
  expect(() => decodePart({ key: "k", revision: "rev-1", timecode: 5, end: 3 })).toThrow(
    /after its start/,
  );
  expect(() => decodePart({ key: "k", revision: "rev-1", timecode: 5, end: 5 })).toThrow(
    /after its start/,
  );
});

test("a revision by itself names the whole saved version, but an end still needs a start", () => {
  const version = { key: "k", revision: "rev-1" };
  expect(decodePart(version)).toEqual(version);
  expect(() => decodePart({ ...version, end: 5 })).toThrow(/after its start/);
});

test("a cut part round-trips the selected piece with its production and range", () => {
  const part = {
    key: "k",
    revision: "rev-1",
    timecode: 3,
    end: 5,
    shot: { production: "p", shot: "hero", number: 3, piece: { index: 1, count: 2 } },
  };

  expect(Schema.encodeSync(PointerPart)(decodePart(part))).toStrictEqual(part);
});

test.each([
  { problem: "no range", target: {} },
  { problem: "no end", target: { timecode: 3 } },
  { problem: "no start", target: { end: 5 } },
  {
    problem: "a box",
    target: { timecode: 3, end: 5, region: { at: 4, x: 0, y: 0, w: 1, h: 1 } },
  },
])("a cut part rejects $problem", ({ target }) => {
  const shot = { production: "p", shot: "hero", number: 3 };
  expect(() => decodePart({ key: "k", revision: "rev-1", shot, ...target })).toThrow(
    "A cut part needs its range and no box",
  );
});

test("a pointer key is the part key, or the video id for a whole-video pointer", () => {
  const whole: ItemPointer = { kind: "item", item: { id: "intro", created: "at" } };

  const part: ItemPointer = {
    kind: "item",
    item: { id: "intro", created: "at" },
    part: { key: "part-1", revision: "rev-1", timecode: 3, end: 5 },
  };

  expect(pointerKey(whole)).toBe("intro");
  expect(pointerKey(part)).toBe("part-1");
  expect(decodePointer(part)).toEqual(part);
});

test("an observation keeps the part's staged evidence", () => {
  const observation = Schema.decodeSync(PointerObservation)({
    id: "intro",
    title: "B",
    key: "part-1",
    opened: "rev-2",
    frames: { from: 90, until: 150 },
    anchor: {
      fps: { num: 30, den: 1 },
      spans: [{ id: "clip", from: 0, until: 10 }],
    },
    evidence: {
      excerpt: "edits/req/pointers/part-1/excerpt.json",
      frame: "edits/req/pointers/part-1/frame.jpg",
    },
  });

  expect(observation).toMatchObject({
    key: "part-1",
    opened: "rev-2",
    frames: { from: 90, until: 150 },
    evidence: { frame: "edits/req/pointers/part-1/frame.jpg" },
  });
});
