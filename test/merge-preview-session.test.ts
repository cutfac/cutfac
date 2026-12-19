import { expect, test } from "bun:test";

import type { LiveFilm } from "../web/src/lib/composition-preview.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";

const preview: LiveFilm = {
  id: "news",
  dir: "items/news",
  revision: "one",
  changes: [],
  assets: {},
  published: false,
  film: {
    version: 1,
    output: "news.mp4",
    width: 320,
    height: 180,
    fps: { num: 30, den: 1 },
    scenes: [{ id: "opening", frames: 90, background: "#101010", layers: [] }],
  },
};

test("starting a merge preview shows its film and closes a history preview", () => {
  const session = new EditorSessions().open("news");
  session.set("media", "other.mp4");
  session.set("previewId", "v1");
  let told = 0;
  session.subscribe(() => {
    told += 1;
  });

  session.set("mergeFilm", preview);

  expect(session.get("media")).toBe(preview.film.output);
  expect(session.get("previewId")).toBeUndefined();
  expect(session.get("mergeFilm")).toBe(preview);
  expect(told).toBe(1);
});

test("switching to another media ends the merge preview and keeps its side effects", () => {
  const session = new EditorSessions().open("news");
  session.set("media", preview.film.output);
  session.set("mergeFilm", preview);
  session.set("zoom", { start: 0, end: 1 });
  expect(session.get("mergeFilm")).toBe(preview);

  session.set("media", "other.mp4");

  expect(session.get("mergeFilm")).toBeUndefined();
  expect(session.get("zoom")).toBeUndefined();
});

test("opening a history preview ends the merge preview", () => {
  const session = new EditorSessions().open("news");
  session.set("media", preview.film.output);
  session.set("mergeFilm", preview);
  expect(session.get("mergeFilm")).toBe(preview);

  session.set("previewId", "v1");

  expect(session.get("mergeFilm")).toBeUndefined();
  expect(session.get("previewId")).toBe("v1");
});

test("a new saved revision ends the merge preview unless the preview is for it", () => {
  const session = new EditorSessions().open("news");
  session.set("mergeFilm", preview);

  session.rememberComposition({ ...preview, revision: "one" });
  expect(session.get("mergeFilm")).toBe(preview);

  session.rememberComposition({ ...preview, revision: "two" });
  expect(session.get("mergeFilm")).toBeUndefined();

  const next = { ...preview, revision: "two" };
  const second = new EditorSessions().open("news");
  second.rememberComposition({ ...preview, revision: "one" });
  second.set("mergeFilm", next);
  second.rememberComposition({ ...preview, revision: "two" });
  expect(second.get("mergeFilm")).toBe(next);

  second.rememberComposition(null);
  expect(second.get("mergeFilm")).toBeUndefined();
});
