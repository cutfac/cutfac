import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { Clock, Effect, FileSystem, Ref } from "effect";

import { requestEdit, resolveEdit, restoreBefore } from "../src/core/edits.ts";
import { InvalidRequest, NotFound } from "../src/core/errors.ts";
import { redo, restoreVersion, undo, updateDetails } from "../src/core/history.ts";
import { recordMedia } from "../src/core/historyMedia.ts";
import { type HistoryDoc, type HistoryEntry, sameContent } from "../src/core/historySchema.ts";
import { MAX_ENTRIES, loadHistory, pushEntry, readHistory } from "../src/core/historyStore.ts";
import { NO_REVISION, staleRevision } from "../src/core/itemRevision.ts";
import { createItem, getItem, updateItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const VIDEO = "[9x16] video.mp4";

const empty: HistoryDoc = { cursor: 0, entries: [], versions: [], heads: {} };

const details = (id: string): HistoryEntry => ({
  kind: "details",
  id,
  at: "2026-01-01T00:00:00Z",
  before: { title: "a" },
  after: { title: "b" },
});

describe("pushEntry", () => {
  test("drops the changes that could have been redone", () => {
    const two = pushEntry(pushEntry(empty, details("1")), details("2"));
    const next = pushEntry({ ...two, cursor: 1 }, details("3"));

    expect(next.entries.map((e) => e.id)).toEqual(["1", "3"]);
    expect(next.cursor).toBe(2);
  });

  test("keeps the latest changes", () => {
    let doc = empty;

    for (let i = 0; i < MAX_ENTRIES + 5; i++) doc = pushEntry(doc, details(String(i)));

    expect(doc.entries).toHaveLength(MAX_ENTRIES);
    expect(doc.cursor).toBe(MAX_ENTRIES);
    expect(doc.entries[0]?.id).toBe("5");
  });
});

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const ws = yield* Workspace;
  const { id } = yield* createItem({ title: "Clip" });
  const video = join(ws.root, "items", id, VIDEO);
  const clock = yield* Ref.make((yield* Clock.currentTimeMillis) - 60_000);

  /** Write the video with a later mtime each time, as an agent's edit would have. */
  const write = Effect.fnUntraced(function* (content: string) {
    yield* fs.writeFileString(video, content);
    const at = new Date(yield* Ref.updateAndGet(clock, (millis) => millis + 1000));
    yield* fs.utimes(video, at, at);
  });

  yield* write("original");
  yield* Ref.set(clock, (yield* Clock.currentTimeMillis) + 60_000);

  /** Request an edit on the video, change it, and resolve the request. */
  const edit = Effect.fnUntraced(function* (result: string) {
    const { feedback } = yield* requestEdit(id, { body: "Brighter", media: VIDEO });
    yield* write(result);
    yield* resolveEdit(id, feedback.id, "Brighter");

    return feedback.id;
  });

  return {
    id,
    write,
    edit,
    content: fs.readFileString(video),
    history: Effect.flatMap(getItem(id), readHistory),
    decision: Effect.map(getItem(id), (item) => item.doc.feedback[0]?.decision),
  };
});

describe("item history", () => {
  it.live("undoes and redoes field changes", () =>
    Effect.gen(function* () {
      const { id } = yield* fixture;

      yield* updateDetails(id, { title: "Launch", hook: "Wait for it" });

      const undone = yield* undo(id);

      expect([undone.doc.title, undone.doc.hook]).toEqual(["Clip", undefined]);
      expect(yield* Effect.flip(undo(id))).toBeInstanceOf(InvalidRequest);

      const redone = yield* redo(id);

      expect([redone.doc.title, redone.doc.hook]).toEqual(["Launch", "Wait for it"]);
      expect(yield* Effect.flip(redo(id))).toBeInstanceOf(InvalidRequest);
    }),
  );

  it.live("leaves a field that changed since alone", () =>
    Effect.gen(function* () {
      const { id } = yield* fixture;

      yield* updateDetails(id, { title: "Launch", hook: "Wait for it" });
      yield* updateItem(id, { title: "Renamed" });

      const undone = yield* undo(id);

      expect([undone.doc.title, undone.doc.hook]).toEqual(["Renamed", undefined]);
    }),
  );

  it.live("records nothing when the fields stay the same", () =>
    Effect.gen(function* () {
      const { id, history } = yield* fixture;

      yield* updateDetails(id, { title: "Clip" });

      expect((yield* history).entries).toEqual([]);
    }),
  );

  it.live("undoes an edit and marks the request rolled back", () =>
    Effect.gen(function* () {
      const { id, edit, history, content, decision } = yield* fixture;
      const feedbackId = yield* edit("edited");
      const doc = yield* history;

      expect(doc.cursor).toBe(1);
      expect(doc.entries[0]).toMatchObject({ kind: "media", cause: "edit", feedbackId });
      expect(doc.versions.map((v) => v.file)).toEqual([
        `edits/${feedbackId}/before.mp4`,
        `edits/${feedbackId}/after.mp4`,
      ]);

      yield* undo(id);

      expect(yield* content).toBe("original");
      expect(yield* decision).toBe("restored");

      yield* redo(id);

      expect(yield* content).toBe("edited");
      expect(yield* decision).toBe("approved");
    }),
  );

  it.live("saves a change made outside a request before undoing", () =>
    Effect.gen(function* () {
      const { id, edit, write, history, content } = yield* fixture;

      yield* edit("edited");
      yield* write("changed by hand");
      yield* undo(id);

      expect(yield* content).toBe("edited");

      const doc = yield* history;

      expect(doc.entries.map((e) => (e.kind === "media" ? e.cause : e.kind))).toEqual([
        "edit",
        "outside",
      ]);
      expect(doc.cursor).toBe(1);

      yield* redo(id);

      expect(yield* content).toBe("changed by hand");
    }),
  );

  it.live("puts an earlier version back as a new one, once", () =>
    Effect.gen(function* () {
      const { id, edit, history, content } = yield* fixture;

      yield* edit("edited");
      const [original] = (yield* history).versions;

      yield* restoreVersion(id, original?.id ?? "");
      yield* restoreVersion(id, original?.id ?? "");

      const { versions, entries } = yield* history;

      expect(yield* content).toBe("original");
      expect(versions.map((v) => v.cause)).toEqual(["original", "edit", "version"]);
      expect(versions.at(-1)).toMatchObject({ source: original?.id, file: original?.file });
      expect(entries.map((e) => (e.kind === "media" ? e.cause : ""))).toEqual(["edit", "version"]);
      expect(yield* Effect.flip(restoreVersion(id, "missing"))).toBeInstanceOf(NotFound);
    }),
  );

  it.live("every version says what put it in, even one a new change cut off from redo", () =>
    Effect.gen(function* () {
      const { id, edit, history } = yield* fixture;

      const first = yield* edit("first");
      yield* undo(id);
      const second = yield* edit("second");

      const { versions, entries } = yield* history;

      expect(versions.map((v) => [v.cause, v.feedbackId])).toEqual([
        ["original", undefined],
        ["edit", first],
        ["edit", second],
      ]);
      expect(entries).toHaveLength(1);
    }),
  );

  it.live("a new change drops the undone ones", () =>
    Effect.gen(function* () {
      const { id, edit, history } = yield* fixture;

      yield* edit("edited");
      yield* undo(id);
      yield* updateDetails(id, { title: "Launch" });

      const doc = yield* history;

      expect(doc.entries.map((e) => e.kind)).toEqual(["details"]);
      expect(doc.cursor).toBe(1);
      expect(yield* Effect.flip(redo(id))).toBeInstanceOf(InvalidRequest);
    }),
  );

  it.live("undoes a rollback", () =>
    Effect.gen(function* () {
      const { id, edit, history, content, decision } = yield* fixture;
      const feedbackId = yield* edit("edited");

      yield* restoreBefore(id, feedbackId);

      const { versions, entries } = yield* history;
      const [original, , rolledBack] = versions;

      expect(yield* content).toBe("original");
      expect(entries.map((e) => (e.kind === "media" ? e.cause : ""))).toEqual(["edit", "restore"]);
      expect(rolledBack).toMatchObject({ cause: "restore", feedbackId });
      // Its copy is the request's own, but it holds what the request started from.
      expect(
        original !== undefined &&
          rolledBack !== undefined &&
          sameContent(versions, original, rolledBack),
      ).toBe(true);

      yield* undo(id);

      expect(yield* content).toBe("edited");
      expect(yield* decision).toBe("approved");

      yield* undo(id);

      expect(yield* content).toBe("original");
      expect(yield* decision).toBe("restored");
    }),
  );

  it.live("tracks a request about the whole item without deciding it", () =>
    Effect.gen(function* () {
      const { id, write, content, decision } = yield* fixture;
      const { feedback } = yield* requestEdit(id, { body: "Tighter cut" });

      yield* write("recut");
      yield* resolveEdit(id, feedback.id, "Recut");
      yield* undo(id);

      expect(yield* content).toBe("original");
      expect(yield* decision).toBeUndefined();
    }),
  );

  it.live("keeps every change recorded at the same time", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { id, history } = yield* fixture;
      const item = yield* getItem(id);
      const clips = Array.from({ length: 4 }, (_, n) => `[9x16] clip-${n}.mp4`);
      const titles = Array.from({ length: 4 }, (_, n) => `Launch ${n}`);
      const tracked = clips.map((media) => ({ media, start: true }));

      const put = (content: string) =>
        Effect.forEach(clips, (clip) => ws.writeText(`${item.dir}/${clip}`, content));

      yield* put("first");
      yield* recordMedia(item, tracked, { cause: "outside" });
      yield* put("changed since");

      yield* Effect.all(
        [
          ...clips.map((media) => recordMedia(item, [{ media }], { cause: "outside" })),
          ...titles.map((title) => updateDetails(id, { title })),
        ],
        { concurrency: "unbounded" },
      );

      const doc = yield* history;
      const recorded = doc.entries.map((e) => (e.kind === "media" ? e.media : e.after.title));

      expect(recorded.toSorted()).toEqual([...clips, ...titles].toSorted());
      expect(doc.cursor).toBe(clips.length + titles.length);
    }),
  );

  it.live("an Undo of the change the user saw refuses a change captured from outside first", () =>
    Effect.gen(function* () {
      const { id, write, edit, content, history } = yield* fixture;

      yield* edit("brighter");
      const item = yield* getItem(id);
      const seen = yield* loadHistory(item);
      const entry = seen.doc.entries[seen.doc.cursor - 1]!.id;
      yield* write("changed outside");

      const ifMatch = { owner: item.doc.created ?? "", history: seen.revision, film: NO_REVISION };
      const error = yield* Effect.flip(undo(id, ifMatch, entry));

      expect(error).toStrictEqual(staleRevision("history", (yield* loadHistory(item)).revision));
      expect(yield* content).toBe("changed outside");
      expect((yield* history).entries.map((e) => e.id)).toEqual([entry, expect.any(String)]);
    }),
  );

  it.live("an outside capture truncating the expected Redo reports stale history", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { id, write, edit } = yield* fixture;
      yield* edit("brighter");
      const item = yield* undo(id);
      const seen = yield* loadHistory(item);
      const entry = seen.doc.entries[seen.doc.cursor]!.id;
      yield* write("changed outside");
      const media = `${item.dir}/${VIDEO}`;
      const outside = yield* ws.digest(media);
      const ifMatch = { owner: item.doc.created ?? "", history: seen.revision, film: NO_REVISION };
      const error = yield* Effect.flip(redo(id, ifMatch, entry));
      const captured = yield* loadHistory(item);
      expect(error).toStrictEqual(staleRevision("history", captured.revision));
      expect(captured.doc.entries).toMatchObject([{ kind: "media", cause: "outside" }]);
      expect(yield* ws.digest(media)).toBe(outside);
    }),
  );
});
