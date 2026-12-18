import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type {
  DetailsChange,
  HistoryDoc,
  HistoryEntry,
  MediaChange,
  MediaVersion,
} from "../web/src/api.ts";
import { historyTarget } from "../web/src/lib/history-preview.ts";

const AT = "2026-10-12T09:00:00.000Z";

const media = (id: string, overrides: Partial<MediaChange> = {}): MediaChange => ({
  kind: "media",
  id,
  at: AT,
  media: "final.mp4",
  from: "v1",
  to: "v2",
  cause: "edit",
  ...overrides,
});

const version = (id: string, revision: string): MediaVersion => ({
  id,
  media: "final.mp4",
  file: `history/${id}.mp4`,
  revision,
  at: AT,
  size: 1_000,
});

const bareVersion = (id: string): MediaVersion => ({
  id,
  media: "final.mp4",
  file: `history/${id}.mp4`,
  at: AT,
  size: 1_000,
});

const details = (id: string): DetailsChange => ({
  kind: "details",
  id,
  at: AT,
  before: { title: "a" },
  after: { title: "b" },
});

const doc = (entries: HistoryEntry[], cursor: number, versions: MediaVersion[]): HistoryDoc => ({
  cursor,
  entries,
  versions,
  heads: {},
});

const current = (revision: string, output = "final.mp4") => ({ output, revision });

const versions = [version("v1", "rev1"), version("v2", "rev2")];

describe("historyTarget", () => {
  test("undo lands on the from version when the board holds the to version", () => {
    const history = doc([media("m1")], 1, versions);

    expect(historyTarget(history, "undo", current("rev2"))).toEqual(Option.some("rev1"));
  });

  test("redo lands on the to version when the board holds the from version", () => {
    const history = doc([media("m1")], 0, versions);

    expect(historyTarget(history, "redo", current("rev1"))).toEqual(Option.some("rev2"));
  });

  test("undo at the start and redo at the end have no target", () => {
    expect(historyTarget(doc([media("m1")], 0, versions), "undo", current("rev1"))).toEqual(
      Option.none(),
    );
    expect(historyTarget(doc([media("m1")], 1, versions), "redo", current("rev2"))).toEqual(
      Option.none(),
    );
  });

  test("a board holding another revision would capture a draft first, so there is no target", () => {
    expect(historyTarget(doc([media("m1")], 1, versions), "undo", current("rev3"))).toEqual(
      Option.none(),
    );
    expect(historyTarget(doc([media("m1")], 0, versions), "redo", current("rev3"))).toEqual(
      Option.none(),
    );
  });

  test("a details change does not move the composition", () => {
    expect(historyTarget(doc([details("d1")], 1, versions), "undo", current("rev2"))).toEqual(
      Option.none(),
    );
    expect(historyTarget(doc([details("d1")], 0, versions), "redo", current("rev1"))).toEqual(
      Option.none(),
    );
  });

  test("a change to another media file does not move this composition", () => {
    const history = doc([media("m1", { media: "other.mp4" })], 1, versions);

    expect(historyTarget(history, "undo", current("rev2"))).toEqual(Option.none());
  });

  test("a landing version with no saved revision has no composition to show", () => {
    const history = doc([media("m1")], 0, [version("v1", "rev1"), bareVersion("v2")]);

    expect(historyTarget(history, "redo", current("rev1"))).toEqual(Option.none());
  });

  test("undo has no target when the leaving or landing version lacks a saved revision", () => {
    const noLeaving = doc([media("m1")], 1, [version("v1", "rev1"), bareVersion("v2")]);

    const noLanding = doc([media("m1")], 1, [bareVersion("v1"), version("v2", "rev2")]);

    expect(historyTarget(noLeaving, "undo", current("rev2"))).toEqual(Option.none());
    expect(historyTarget(noLanding, "undo", current("rev2"))).toEqual(Option.none());
  });
});
