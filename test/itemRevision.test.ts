import { expect } from "bun:test";
import { createHash } from "node:crypto";

import { Effect } from "effect";

import { updateDetails } from "../src/core/history.ts";
import { NO_REVISION, staleRevision } from "../src/core/itemRevision.ts";
import { type Item, addFeedback, createItem, getItem } from "../src/core/items.ts";
import { changeKept, keptRevisionDetail, loadKept } from "../src/core/keptStore.ts";
import { loadPlanning } from "../src/core/planningFile.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("revisions"));

const owner = (item: Item) => item.doc.created ?? "";

const note = (id: string, x = 0, y = 0) => ({ id, kind: "note" as const, x, y, text: id });

const addNote = (item: Item, id: string) =>
  changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note(id) }] });

const planningOf = (id: string) => Effect.flatMap(getItem(id), loadPlanning);

it.live("a details change read before another is refused, and nothing is written", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Harbor" });
    yield* updateDetails(item.id, { title: "Harbor at dawn" });
    const seen = yield* getItem(item.id);
    const changed = yield* updateDetails(item.id, { hook: "Wait for it" });
    const files = [`${item.dir}/item.yaml`, `${item.dir}/history/history.yaml`];
    const before = yield* Effect.forEach(files, ws.readText);

    const error = yield* Effect.flip(
      updateDetails(item.id, { title: "Old harbor" }, { owner: owner(seen), item: seen.revision }),
    );

    expect(error).toStrictEqual(staleRevision("item", changed.revision));
    expect(yield* Effect.forEach(files, ws.readText)).toEqual(before);
  }),
);

it.live("editing item.yaml by hand makes the revision read before it stale", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Harbor" });
    const file = `${item.dir}/item.yaml`;

    yield* ws.writeText(file, `# edited by hand\n${yield* ws.readText(file)}`);
    const edited = yield* getItem(item.id);

    expect(edited.doc).toEqual(item.doc);

    const error = yield* Effect.flip(
      updateDetails(item.id, { title: "Mine" }, { owner: owner(item), item: item.revision }),
    );

    expect(error).toStrictEqual(staleRevision("item", edited.revision));
  }),
);

it.live("a plan change from a revision read before another is refused", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Harbor" });
    yield* addNote(item, "a");
    const seen = yield* planningOf(item.id);
    yield* addNote(item, "b");
    const text = yield* ws.readText(`${item.dir}/planning.json`);

    const error = yield* Effect.flip(
      changePlanning(
        item.id,
        { kind: "canvas", ops: [{ op: "remove", id: "a" }] },
        { owner: owner(item), planning: seen.revision },
      ),
    );

    expect(error).toStrictEqual(staleRevision("planning", (yield* planningOf(item.id)).revision));
    expect(yield* ws.readText(`${item.dir}/planning.json`)).toBe(text);
  }),
);

it.live("a restored older plan makes a revision of the same counter stale", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Harbor" });
    const file = `${item.dir}/planning.json`;
    yield* addNote(item, "a");
    const older = yield* ws.readText(file);
    yield* addNote(item, "b");
    const seen = yield* planningOf(item.id);

    yield* ws.writeText(file, older);
    yield* addNote(item, "c");

    expect((yield* readPlanning(item)).revision).toBe(seen.book.revision);

    const error = yield* Effect.flip(
      changePlanning(
        item.id,
        { kind: "canvas", ops: [{ op: "remove", id: "b" }] },
        { owner: owner(item), planning: seen.revision },
      ),
    );

    expect(error).toStrictEqual(staleRevision("planning", (yield* planningOf(item.id)).revision));
  }),
);

it.live("without planning.json, a plan read before new feedback is stale", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Harbor" });
    const seen = yield* planningOf(item.id);
    yield* addFeedback(item.id, { body: "Plan it", creative: { kind: "ideas" } });

    const error = yield* Effect.flip(
      addNoteGuarded(item, { owner: owner(item), planning: seen.revision }),
    );

    expect(error).toStrictEqual(staleRevision("planning", (yield* planningOf(item.id)).revision));
    expect(yield* ws.exists(`${item.dir}/planning.json`)).toBe(false);
  }),
);

it.live("a video deleted and made again under its name refuses the old one's writes", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const first = yield* createItem({ title: "Harbor" });
    const seen = yield* planningOf(first.id);
    yield* ws.remove(first.dir);

    yield* ws.writeText(
      `${first.dir}/item.yaml`,
      "title: Harbor\nstatus: drafting\ncreated: 2031-01-01T00:00:00.000Z\n",
    );

    const error = yield* Effect.flip(
      addNoteGuarded(first, { owner: owner(first), planning: seen.revision }),
    );

    expect(error).toStrictEqual(staleRevision("owner", "2031-01-01T00:00:00.000Z"));
    expect(yield* ws.exists(`${first.dir}/planning.json`)).toBe(false);
  }),
);

it.live("a kept list is checked by its bytes, so a corrupt one can still be reset", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Harbor" });
    const file = `${item.dir}/pointers.json`;
    yield* ws.writeText(file, "{ not json");

    const corrupt = createHash("sha256").update("{ not json").digest("hex");

    const stale = yield* Effect.flip(
      changeKept(item.id, { reset: true }, { owner: owner(item), kept: NO_REVISION }),
    );

    expect(stale).toStrictEqual(staleRevision("kept", corrupt));
    expect(yield* ws.readText(file)).toBe("{ not json");

    yield* changeKept(item.id, { reset: true }, { owner: owner(item), kept: corrupt });

    expect(yield* ws.readText(file)).not.toBe("{ not json");
  }),
);

it.live("a reset cannot replace different corrupt kept bytes that decode to the same text", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Harbor" });
    const file = `${item.dir}/pointers.json`;
    yield* ws.writeBytes(file, Uint8Array.of(0xff));
    const seen = yield* keptRevisionDetail(item);
    const replacement = Uint8Array.of(0xfe);
    yield* ws.writeBytes(file, replacement);
    const current = yield* loadKept(item.id);

    const error = yield* Effect.flip(
      changeKept(item.id, { reset: true }, { owner: owner(item), kept: seen.revision }),
    );

    expect(current.revision).not.toBe(seen.revision);
    expect(current.revision).toBe(createHash("sha256").update(replacement).digest("hex"));
    expect(error).toStrictEqual(staleRevision("kept", current.revision));
    expect(yield* ws.peekBytes(yield* ws.abs(file), 2)).toEqual(replacement);
  }),
);

function addNoteGuarded(item: Item, ifMatch: { owner: string; planning: string }) {
  return changePlanning(
    item.id,
    { kind: "canvas", ops: [{ op: "add", item: note("late") }] },
    ifMatch,
  );
}
