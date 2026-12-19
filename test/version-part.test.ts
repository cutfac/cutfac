import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { PartItem } from "../src/core/variantMergeSchema.ts";
import type { Feedback } from "../web/src/api.ts";
import {
  allSeen,
  cutInside,
  knownChoices,
  secondsText,
  sessionMoved,
  stillOwns,
  takenPart,
  type SessionSnapshot,
} from "../web/src/lib/version-part.ts";

const item = (id: string, overrides: Partial<PartItem> = {}): PartItem => ({
  id,
  kind: "edge",
  part: "shot",
  scene: "s1",
  choice: "mine",
  ...overrides,
});

const feedback = (variants: NonNullable<Feedback["variants"]>): Feedback => ({
  id: "f",
  at: "2026-01-01T00:00:00.000Z",
  author: "user",
  body: "Take part of the version",
  status: "open",
  variants,
});

describe("secondsText", () => {
  test("shows under a minute in seconds, rounded to tenths without a trailing .0", () => {
    expect(secondsText(0)).toEqual({ text: "0", clock: false });
    expect(secondsText(12)).toEqual({ text: "12", clock: false });
    expect(secondsText(10.5)).toEqual({ text: "10.5", clock: false });
    expect(secondsText(10.54)).toEqual({ text: "10.5", clock: false });
    expect(secondsText(11.96)).toEqual({ text: "12", clock: false });
    expect(secondsText(59.94)).toEqual({ text: "59.9", clock: false });
  });

  test("switches to minutes and seconds once rounding reaches a minute", () => {
    expect(secondsText(59.96)).toEqual({ text: "1:00", clock: true });
    expect(secondsText(60)).toEqual({ text: "1:00", clock: true });
    expect(secondsText(65)).toEqual({ text: "1:05", clock: true });
    expect(secondsText(65.5)).toEqual({ text: "1:05.5", clock: true });
    expect(secondsText(3599.96)).toEqual({ text: "60:00", clock: true });
  });
});

describe("cutInside", () => {
  test("offers the first split point strictly inside a boundary item's current range", () => {
    const edge = item("cover", { mine: { from: 300, until: 450 } });

    expect(cutInside(edge, [300, 330, 360, 450])).toEqual(Option.some(330));
    expect(cutInside(edge, [300, 450])).toEqual(Option.none());
  });

  test("ignores conflicts and items with no current range", () => {
    const conflict = item("cover", { kind: "conflict", mine: { from: 300, until: 450 } });
    const removed = item("cover");

    expect(cutInside(conflict, [330])).toEqual(Option.none());
    expect(cutInside(removed, [330])).toEqual(Option.none());
  });
});

test("choices for items no longer in the preview are dropped", () => {
  const items = [item("a"), item("b")];

  expect(knownChoices({ a: "theirs", b: "mine", gone: "theirs" }, items)).toEqual({
    a: "theirs",
    b: "mine",
  });
});

test("a new preview counts as the same comparison only while every item was already shown", () => {
  const before = [item("a"), item("b")];

  expect(allSeen(before, [item("b")])).toBe(true);
  expect(allSeen(before, [])).toBe(true);
  expect(allSeen(before, [item("b"), item("c")])).toBe(false);
});

test("a preview only releases the film object it put in the session, not an equal copy", () => {
  const film = { revision: "rev" };

  expect(stillOwns(film, film)).toBe(true);
  expect(stillOwns(film, { ...film })).toBe(false);
  expect(stillOwns(film, undefined)).toBe(false);
  expect(stillOwns(undefined, film)).toBe(false);
});

test("sessionMoved notices a media, history preview, or saved revision change", () => {
  const snapshot: SessionSnapshot = { media: "film.mp4", previewId: undefined, revision: "r1" };

  expect(sessionMoved(snapshot, { ...snapshot })).toBe(false);
  expect(sessionMoved(snapshot, { ...snapshot, media: "other.mp4" })).toBe(true);
  expect(sessionMoved(snapshot, { ...snapshot, previewId: "v1" })).toBe(true);
  expect(sessionMoved(snapshot, { ...snapshot, revision: "r2" })).toBe(true);
});

test("a picked take shows its part only while a combined result is in use", () => {
  expect(takenPart(feedback({ saved: [] }))).toEqual(Option.none());
  expect(takenPart(feedback({ saved: [], part: { start: 12, end: 15 } }))).toEqual(Option.none());
  expect(takenPart(feedback({ saved: [], combined: "rev" }))).toEqual(Option.some("unknown"));
  expect(takenPart(feedback({ saved: [], combined: "rev", part: { start: 12, end: 15 } }))).toEqual(
    Option.some({ start: 12, end: 15 }),
  );
});
