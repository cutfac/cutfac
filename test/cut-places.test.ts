import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import type { HistoryDoc, MediaChange, MediaVersion } from "../src/core/historySchema.ts";
import type { Feedback } from "../web/src/api.ts";
import { stripEn } from "../web/src/i18n/strip-en.ts";
import { stripKo } from "../web/src/i18n/strip-ko.ts";
import { madeByProduction, productionFor } from "../web/src/lib/cut-lineage.ts";
import { cutMap } from "../web/src/lib/cut-map.ts";
import { readSessions } from "../web/src/lib/editor-snapshot.ts";
import {
  cutRef,
  describeRequestTarget,
  describeTarget,
  NO_TARGET,
  withRange,
  withRegion,
} from "../web/src/lib/target.ts";
import { plan, scene, video } from "./cutFixtures.ts";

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

const boxAt = (time: string) => `box at ${time}`;

const cutEn = (cut: { number: number }) => stripEn.cutLabel(cut.number);

const cutKo = (cut: { number: number }) => stripKo.cutLabel(cut.number);

describe("productionFor", () => {
  test("prefers the production whose history made the film", () => {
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

  test("keeps a production whose planned cuts are all gone when it made the film", () => {
    const film = video([scene("extra", 30)]);
    const p1 = production("p1", ["a", "b"]);
    const history = historyDoc([videoVersion("v1", "p1")], "v1");
    const found = Option.getOrThrow(productionFor([p1], history, film));

    expect(found.feedback.id).toBe("p1");
    expect(cutMap(film, found.plan).missing.map((entry) => entry.number)).toEqual([1, 2]);
  });

  test("keeps the production that made the film when the head is not a production's version", () => {
    const film = video([scene("a", 30), scene("b", 30)]);
    const p1 = production("p1", ["a", "b"]);
    const p2 = production("p2", ["a", "b", "c"]);
    const history = historyDoc([videoVersion("v1", "p1"), editedVersion("v2")], "v2");

    expect(Option.getOrThrow(productionFor([p1, p2], history, film)).feedback.id).toBe("p1");
  });

  test("follows the head's lineage past a production whose version was undone", () => {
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

  test("follows the revision a restore-before reverted to", () => {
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

  test("follows the version before a request's first change when a restore's revision matches nothing", () => {
    const film = video([scene("a", 30), scene("b", 30)]);
    const p = production("p1", ["a", "b"]);
    const a = production("a1", ["a", "b"]);

    const versions = [
      revisionVersion("v0", "original", "r0"),
      revisionVersion("v1", "edit", "r-p", "p1"),
      revisionVersion("v2", "edit", "6a11c692", "775018b0"),
      revisionVersion("v3", "edit", "cc8e71ca", "a1"),
      revisionVersion("v4", "edit", "93f76049", "a1"),
      revisionVersion("v5", "restore", "f6a9c521", "a1"),
      revisionVersion("v6", "edit", "1212c6df"),
      revisionVersion("v7", "edit", "3f9f19c9", "b0baf740"),
    ];

    const edits = versions
      .slice(1)
      .map((version, index) =>
        mediaChange(
          `e${index + 1}`,
          versions[index]!.id,
          version.id,
          version.cause === "restore" ? "restore" : "edit",
          version.feedbackId,
        ),
      );

    const history = historyDoc(versions, "v7", edits);

    expect(Option.getOrThrow(productionFor([p, a], history, film)).feedback.id).toBe("p1");
    expect({
      p: madeByProduction([p, a], history, film, "p1"),
      a: madeByProduction([p, a], history, film, "a1"),
    }).toEqual({ p: true, a: false });
  });

  test("does not count a production whose versions were undone by its own restore", () => {
    const film = video([scene("a", 30), scene("b", 30)]);
    const p = production("p1", ["a", "b"]);
    const a = production("a1", ["a", "b"]);

    const versions = [
      revisionVersion("v0", "edit", "r-a", "a1"),
      revisionVersion("v1", "edit", "r-p", "p1"),
      revisionVersion("v2", "restore", "r-restore", "a1"),
      revisionVersion("v3", "edit", "r-head"),
    ];

    const edits = versions
      .slice(1)
      .map((version, index) =>
        mediaChange(
          `e${index + 1}`,
          versions[index]!.id,
          version.id,
          version.cause === "restore" ? "restore" : "edit",
          version.feedbackId,
        ),
      );

    const history = historyDoc(versions, "v3", edits);

    expect(Option.getOrThrow(productionFor([p, a], history, film)).feedback.id).toBe("p1");
  });

  test("resolves a restore-before's start from its first edit entry, not an undone branch neighbor", () => {
    const film = video([scene("a", 30), scene("b", 30)]);
    const q = production("q1", ["a", "b"]);
    const p = production("p1", ["a", "b"]);
    const a = production("a1", ["a", "b"]);

    const versions = [
      revisionVersion("v0", "original", "r0", "q1"),
      revisionVersion("v1", "edit", "r-a", "a1"),
      revisionVersion("v2", "edit", "r-p", "p1"),
      revisionVersion("v3", "restore", "r-restore", "p1"),
    ];

    const edits = [
      mediaChange("eP", "v0", "v2", "edit", "p1"),
      mediaChange("eR", "v2", "v3", "restore", "p1"),
    ];

    const history = historyDoc(versions, "v3", edits);

    expect(Option.getOrThrow(productionFor([q, p, a], history, film)).feedback.id).toBe("q1");
  });

  test("does not walk forward past a restore to a later version in the versions list", () => {
    const film = video([scene("a", 30), scene("b", 30)]);
    const q = production("q1", ["a", "b"]);
    const p = production("p1", ["a", "b"]);
    const x = production("x1", ["a", "b"]);

    const versions = [
      revisionVersion("v0", "original", "r0", "q1"),
      revisionVersion("v1", "restore", "r-restore", "p1"),
      revisionVersion("v2", "edit", "r-x", "x1"),
      revisionVersion("v3", "edit", "r-p", "p1"),
      revisionVersion("v4", "restore", "r-x-restore", "x1"),
    ];

    const history = historyDoc(versions, "v1", [mediaChange("eR", "v0", "v1", "restore", "p1")]);

    expect(Option.getOrThrow(productionFor([q, p, x], history, film)).feedback.id).toBe("p1");
  });

  test("prefers the production covering more of the film over a newer overlapping one", () => {
    const film = video([scene("a", 30), scene("b", 30)]);
    const p1 = production("p1", ["a", "b"]);
    const p2 = production("p2", ["b", "c"]);
    const history = historyDoc([videoVersion("v1", "p1"), videoVersion("v2", "p2")], "v2");

    expect(Option.getOrThrow(productionFor([p1, p2], history, film)).feedback.id).toBe("p1");
  });

  test("picks a production composed for the film before its render lands", () => {
    const film = video([scene("b", 30), scene("c", 30)]);
    const p1 = production("p1", ["a", "b"]);
    const p2 = production("p2", ["b", "c"]);
    const history = historyDoc([videoVersion("v1", "p1")], "v1");

    expect(Option.getOrThrow(productionFor([p1, p2], history, film)).feedback.id).toBe("p2");
  });

  test("breaks a coverage tie by the production behind the restored head", () => {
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

describe("madeByProduction", () => {
  test("only the production that made the head film matches, even when both share the output name", () => {
    const film = video([scene("a", 30), scene("b", 30)]);
    const p1 = production("p1", ["a", "b"]);
    const p2 = production("p2", ["a", "b"]);
    const history = historyDoc([videoVersion("v1", "p1"), videoVersion("v2", "p2")], "v2");

    expect({
      p1: madeByProduction([p1, p2], history, film, "p1"),
      p2: madeByProduction([p1, p2], history, film, "p2"),
    }).toEqual({ p1: false, p2: true });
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
