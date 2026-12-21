import { expect, test } from "bun:test";

import { Result } from "effect";

import { applyClipCommand } from "../src/core/clipCommands.ts";
import { changedRanges, timeline, type Caption } from "../src/core/composition.ts";
import { addCaption, captionsAt, editCaption, withCaption } from "../web/src/lib/caption-edit.ts";
import { BitmapCache, CompositionImages } from "../web/src/lib/composition-images.ts";
import type { LiveFilm } from "../web/src/lib/composition-preview.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import { withRange } from "../web/src/lib/target.ts";
import { reviewRanges } from "../web/src/lib/timeline-window.ts";

const request = (key: string, url = key) => ({ key, url, width: 2, height: 2 });

type Picture = { width: number; height: number; close(): void };

function setup(slots = 1, storage: number | BitmapCache<Picture> = 32) {
  const released: string[] = [];
  const tasks: { url: string; signal: AbortSignal; finish: () => Promise<void> }[] = [];

  const images = new CompositionImages<Picture>(
    (url, signal) => {
      const result = Promise.withResolvers<Picture>();
      tasks.push({
        url,
        signal,
        finish: async () => {
          result.resolve({ width: 2, height: 2, close: () => released.push(url) });
          await result.promise;
          await Promise.resolve();
        },
      });

      return result.promise;
    },
    () => {},
    storage,
    slots,
  );

  return { images, tasks, released };
}

test("a scrub promotes shared work and preempts prefetch for the latest visible frame", async () => {
  const { images, tasks, released } = setup();

  const a = request("a"),
    b = request("b"),
    c = request("c");

  images.plan([a, b], new Set(["b"]));
  expect(tasks.map((t) => t.url)).toEqual(["b"]);
  images.plan([b, b, a], new Set(["b"]));
  expect(tasks).toHaveLength(1);
  await tasks[0]?.finish();
  images.plan([b, a], new Set(["b"]));
  images.plan([a, c], new Set(["c"]));
  expect(tasks.map((t) => t.url)).toEqual(["b", "a", "c"]);
  expect(tasks[1]?.signal.aborted).toBe(true);
  await tasks[1]?.finish();
  expect(images.get("a")).toBeUndefined();
  expect(released).toContain("a");
  images.dispose();
  await tasks[2]?.finish();
  expect(released.toSorted()).toEqual(["a", "b", "c"]);
});

test("switching videos reuses finished images, cancels pending work and closes them on workspace exit", async () => {
  const cache = new BitmapCache<Picture>(32);
  const first = setup(2, cache);

  const a = request("title"),
    b = request("video");

  first.images.plan([a, b], new Set([a.key]));
  await first.tasks[0]!.finish();
  first.images.dispose();
  const next = setup(2, cache);
  next.images.plan([a, b], new Set([a.key, b.key]));
  expect(next.tasks.map((task) => task.url)).toEqual(["video"]);
  await first.tasks[1]!.finish();
  expect(first.released).toEqual(["video"]);
  await next.tasks[0]!.finish();
  next.images.dispose();
  cache.dispose();
  expect(first.released).toEqual(["video", "title"]);
  expect(next.released).toEqual(["video"]);
});

test("the prefetch budget includes in-flight pixels and frees old bitmaps on a seek", async () => {
  const { images, tasks, released } = setup(4);

  const a = request("a"),
    b = request("b"),
    c = request("c");

  images.plan([a, b, c], new Set(["a"]));
  expect(tasks.map((t) => t.url)).toEqual(["a", "b"]);
  await Promise.all(tasks.map((t) => t.finish()));
  images.plan([b, c], new Set(["c"]));
  await tasks[2]?.finish();
  expect(released).toEqual(["a"]);
  expect(images.get("b")).toBeDefined();
  expect(images.get("c")).toBeDefined();
  images.dispose();
});

test("returning to a video after the preview reattaches keeps its draft, selection and frame isolated", () => {
  const sessions = new EditorSessions();
  const a = sessions.open("first");
  const p = a.player;

  const show = () => {
    const dispose = p.attachComposition(() => undefined);
    p.updateComposition(30, 9 / 16, 1 / 30);

    return dispose;
  };

  const leave = show();
  p.seek(12.5);
  a.set("target", { start: 12, end: 15 });
  a.set("message", "Move title up");
  a.leave();
  leave();
  const b = sessions.open("second");
  b.set("message", "Remove music");
  expect(b.get("target")).toEqual({});
  const back = sessions.open("first");
  show()();
  const dispose = show();
  expect(back.player.getState().time).toBe(12.5);
  expect(back.get("target")).toEqual({ start: 12, end: 15 });
  expect(back.get("message")).toBe("Move title up");
  dispose();
});

test("review plays a change across a scene cut together without skipping over an untouched frame", () => {
  const ranges = [
    { from: 330, until: 360 },
    { from: 360, until: 390 },
    { from: 391, until: 414 },
  ];

  expect(reviewRanges(ranges)).toEqual([
    { from: 330, until: 390 },
    { from: 391, until: 414 },
  ]);
});

const caption: Caption = {
  id: "heading",
  kind: "text",
  text: "Today",
  color: "#ffffff",
  x: 90,
  y: 60,
  size: 24,
};

const film = (title: Caption): LiveFilm => ({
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
    fps: { num: 30000, den: 1001 },
    scenes: [
      { id: "opening", frames: 90, background: "#101010", layers: [title] },
      { id: "closing", frames: 90, background: "#101010", layers: [] },
    ],
  },
});

test("keeping a selection and undoing it keep the playhead on the same picture", () => {
  const before = film(caption);

  const after = {
    ...before,
    film: Result.getOrThrow(
      applyClipCommand(before.film, { kind: "trim", range: { from: 90, until: 120 } }),
    ),
  };

  const player = new EditorSessions().open("news").player;
  const close = player.attachComposition(() => undefined);

  const show = (doc: LiveFilm, prior?: LiveFilm) =>
    player.updateComposition(
      (doc.film.scenes.reduce((n, s) => n + s.frames, 0) * 1001) / 30000,
      16 / 9,
      1001 / 30000,
      prior ? { before: prior.film, after: doc.film } : undefined,
    );

  show(before);
  player.seek(3.5035);
  show(after, before);
  expect(player.position).toBeCloseTo(0.5005, 6);
  show(before, after);
  expect(player.position).toBeCloseTo(3.5035, 6);
  player.seekOnLoad(0.1);
  show(after, before);
  expect(player.position).toBe(0.1);
  close();
});

test("a one-frame marker at 29.97 fps changes only that frame", () => {
  const base = film(caption);
  const fps = 30000 / 1001;
  const range = withRange({}, 1 / fps, 2 / fps, fps);
  const edit = addCaption(base, range, 0, "Here");
  expect(changedRanges(base.film, withCaption(edit))).toEqual([{ from: 1, until: 2 }]);
});

test("editing the middle of an animated title preserves its path and both untouched ends", () => {
  const title = { ...caption, toX: 220, easing: "easeInOut" as const };
  const base = film(title);
  const shot = timeline(base.film)[0]!;
  const edit = editCaption(base, { start: 1.001, end: 2.002 }, shot, title);
  const next = withCaption({ ...edit, caption: { ...edit.caption, text: "Now" } });
  expect(changedRanges(base.film, next)).toEqual([{ from: 30, until: 60 }]);

  for (const at of [12, 30, 40, 59, 65, 77]) {
    const t = (at * 1001) / 30000;
    const actual = captionsAt(next, t)[0];
    expect(actual?.caption.text).toBe(at >= 30 && at < 60 ? "Now" : "Today");
    expect(actual?.bounds).toEqual(captionsAt(base.film, t)[0]?.bounds);
  }
});

test("an inserted caption stays editable as one cue across a cut", () => {
  const base = film(caption);
  const range = { start: 2.002, end: 4.004 };
  const doc = { ...base, film: withCaption(addCaption(base, range, 2.002, "Draft")) };
  const hit = captionsAt(doc.film, 3.5)[0]!;
  const edit = editCaption(doc, {}, hit.shot, hit.caption);
  const next = withCaption({ ...edit, caption: { ...edit.caption, text: "Revised" } });
  expect([2.8, 3.2].map((time) => captionsAt(next, time)[0]?.caption.text)).toEqual([
    "Revised",
    "Revised",
  ]);
});

test("dragging a draft's start and clearing its text removes only the new range", () => {
  const base = film(caption);
  const shot = timeline(base.film)[0]!;
  const draft = editCaption(base, { start: 1.001, end: 2.002 }, shot, caption);
  const session = new EditorSessions().open("news");
  session.set("caption", { ...draft, caption: { ...caption, text: "" } });
  session.set("target", { start: 1.5015, end: 2.002 });
  const next = withCaption(session.get("caption")!);
  expect(captionsAt(next, 1.8)).toEqual([]);
  expect(changedRanges(base.film, next)).toEqual([{ from: 45, until: 60 }]);
});

test("switching to the original during a caption edit leaves the original and the draft independent", () => {
  const session = new EditorSessions().open("footage");
  const doc = film(caption);
  const selected = { start: 1.001, end: 2.002 };
  session.set("media", "source.mp4");
  session.set("target", selected);
  session.beginCaption({ ...addCaption(doc, selected, 0, "New overlay"), source: "source.mp4" });
  expect(session.get("media")).toBe(doc.film.output);
  session.set("media", "source.mp4");
  session.set("target", { start: 3.003, end: 4.004 });
  expect(session.editing()).toBeFalse();
  session.set("media", doc.film.output);
  expect(session.get("caption")?.range).toEqual({ from: 30, until: 60 });
  expect(session.get("target")).toEqual(selected);
  session.cancelCaption();
  expect(session.get("media")).toBe("source.mp4");
});

const episode = (id: string, created = "2026-10-01") => ({
  revisions: { item: "item", planning: "plan", history: "none", kept: "none" },
  id,
  dir: `items/${id}`,
  running: false,
  media: [{ name: "raw.mp4", kind: "video" as const, size: 100, mtime: 0 }],
  docs: {},
  doc: { title: id, status: "drafting" as const, sources: [], sessions: {}, feedback: [], created },
  history: { cursor: 0, entries: [], versions: [], heads: {} },
  references: [{ name: "guide", path: "references/guide", dir: false, size: 1, mtime: 0 }],
  updatedAt: 0,
});

test("reopening two videos restores their different drafts and playheads without repeating a send or apply", async () => {
  let saved = "";

  const first = new EditorSessions("/work", null, (value) => {
    saved = value;
  });

  const raw = first.open("raw");
  raw.rememberItem(episode("raw"));
  first.activate("raw");
  raw.player.attachComposition(() => undefined);
  raw.player.updateComposition(10, 1, 1 / 30);
  raw.player.seek(3.5);
  raw.player.toggleMute();
  raw.set("target", { start: 3, end: 5, region: { x: 0.2, y: 0.3, w: 0.6, h: 0.5, at: 3.5 } });
  raw.set("media", "raw.mp4");
  raw.set("zoom", { start: 2, end: 6 });
  raw.set("loop", false);
  raw.set("boxMessage", "이 부분만");
  raw.set("boxVersions", 3);
  raw.set("boxAttachments", ["references/guide", "removed"]);
  raw.set("sendingBox", true);
  raw.leave();
  const title = first.open("news");
  title.rememberItem(episode("news"));
  first.activate("news");
  title.player.attachComposition(() => undefined);
  title.player.updateComposition(6.006, 16 / 9, 1001 / 30000);
  title.set("message", "Line one\nLine two");
  title.set("target", { start: 1.001 });
  title.beginCaption({ ...addCaption(film(caption), {}, 2.002, "New"), pending: true });
  title.set(
    "caption",
    (current) => current && { ...current, caption: { ...current.caption, text: "" } },
  );
  title.player.seek(2.5025);
  await Promise.resolve();
  const next = new EditorSessions("/work", saved);
  expect([...next.drafts()].toSorted()).toEqual(["news", "raw"]);
  const opened = next.open("news");
  opened.rememberItem(episode("news"));
  opened.rememberComposition(film(caption));
  opened.player.attachComposition(() => undefined);
  opened.player.updateComposition(6.006, 16 / 9, 1001 / 30000);
  expect(opened.player.getState()).toMatchObject({ paused: true, time: 2.5025 });
  expect(opened.get("caption")?.caption.text).toBe("");
  expect(opened.get("caption")?.pending).toBeFalsy();
  expect(opened.get("message")).toBe("Line one\nLine two");
  opened.cancelCaption();
  expect(opened.get("target")).toEqual({ start: 1.001 });
  const second = next.open("raw");
  second.rememberItem(episode("raw"));
  second.player.attachComposition(() => undefined);
  expect(second.player.getState()).toMatchObject({ time: 3.5, muted: true, paused: true });
  expect(second.get("boxMessage")).toBe("이 부분만");
  expect(second.get("boxVersions")).toBe(3);
  expect(second.get("boxAttachments")).toEqual(["references/guide"]);
  expect(second.get("sendingBox")).toBeFalse();
  expect(second.get("target")).toEqual(raw.get("target"));
  expect(second.get("zoom")).toEqual({ start: 2, end: 6 });
  expect(second.get("loop")).toBeFalse();
  expect(second.get("media")).toBe("raw.mp4");
  expect(new EditorSessions("/other", saved).drafts().size).toBe(0);
  const replacement = new EditorSessions("/work", saved).open("news");
  replacement.rememberItem(episode("news", "2026-12-01"));
  expect(replacement.get("message")).toBe("");
});

test("reusing a deleted video's id in an open workspace starts a clean session", () => {
  const sessions = new EditorSessions();
  const first = sessions.open("clip");
  first.rememberItem(episode("clip"));
  first.set("message", "Old request");
  first.set("target", { start: 1, end: 3 });
  first.player.restore(2, true);
  first.leave();
  sessions.invalidate();
  const next = sessions.open("clip");
  next.rememberItem(episode("clip", "2026-12-01"));
  expect(next.get("message")).toBe("");
  expect(next.get("target")).toEqual({});
  expect(next.player.position).toBe(0);
  expect(sessions.drafts().size).toBe(0);
});

test("undoing an agent rewrite after restart applies a pending title to the original scenes", async () => {
  let json = "";

  const sessions = new EditorSessions("/work", null, (value) => {
    json = value;
  });

  const editor = sessions.open("news");
  const original = film(caption);
  editor.rememberItem(episode("news"));
  editor.beginCaption(editCaption(original, {}, timeline(original.film)[0]!, caption));
  editor.set("caption", (edit) => edit && { ...edit, caption: { ...caption, text: "Draft" } });
  await Promise.resolve();

  const reopened = new EditorSessions("/work", json).open("news");
  reopened.rememberItem(episode("news"));
  reopened.rememberComposition({
    ...original,
    revision: "two",
    film: {
      ...original.film,
      scenes: original.film.scenes.map((s) => ({ ...s, background: "#ff3333", layers: [] })),
    },
  });
  expect(reopened.get("caption")?.caption.text).toBe("Draft");
  reopened.rememberComposition(original);
  const saved = withCaption(reopened.get("caption")!);
  expect(saved.scenes[1]).toEqual(original.film.scenes[1]);
  expect(captionsAt(saved, 0)[0]?.caption.text).toBe("Draft");
});

test("an unsent range follows the same shot across a restart and refuses a deleted target", async () => {
  let saved = "";

  const first = new EditorSessions("/work", null, (json) => {
    saved = json;
  });

  const active = first.open("news");
  const original = film(caption);
  active.rememberItem(episode("news"));
  active.rememberComposition(original);
  active.set("target", { start: 3.003, end: 4.004 });
  active.set("message", "Replace the ending");
  await Promise.resolve();
  const reopened = new EditorSessions("/work", saved).open("news");
  reopened.rememberItem(episode("news"));
  const [opening, closing] = original.film.scenes;
  reopened.rememberComposition({
    ...original,
    revision: "earlier",
    film: { ...original.film, scenes: [closing!, opening!] },
  });
  expect(reopened.get("target")).toEqual({ start: 0, end: 1.001 });
  reopened.rememberComposition({
    ...original,
    revision: "removed",
    film: { ...original.film, scenes: [opening!] },
  });
  expect(reopened.get("target")).toEqual({ lost: true });
  expect(reopened.get("message")).toBe("Replace the ending");
  reopened.rememberComposition(original);
  expect(reopened.get("target")).toEqual({ start: 3.003, end: 4.004 });
});

test("an unsent selection keeps its exact source edges through speed rounding and undo", () => {
  const active = new EditorSessions().open("news");
  const before = film(caption);
  active.rememberComposition(before);
  const target = { start: (31 * 1001) / 30000, end: (33 * 1001) / 30000 };
  active.set("target", target);

  const faster = Result.getOrThrow(
    applyClipCommand(before.film, { kind: "speed", rate: 2, range: { from: 0, until: 90 } }),
  );

  active.rememberComposition({ ...before, film: faster, revision: "faster" });
  expect(active.get("target")).toEqual({ start: (15 * 1001) / 30000, end: (17 * 1001) / 30000 });
  active.rememberComposition(before);
  expect(active.get("target")).toEqual(target);
});
