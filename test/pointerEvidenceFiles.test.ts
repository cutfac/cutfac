import { describe, expect } from "bun:test";

import { Crypto, Deferred, Effect, Fiber, Ref, Result } from "effect";

import { NotFound, WorkspaceError } from "../src/core/errors.ts";
import { checkItemPointers } from "../src/core/itemPointers.ts";
import { type Item, addFeedback, createItem, getItem } from "../src/core/items.ts";
import { stagePointerFrame } from "../src/core/pointerFrames.ts";
import { Workspace, type WorkspaceService } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import {
  ask,
  editable,
  evidenceOf,
  gate,
  idsFrom,
  interruptedAt,
  otherProcess,
  partOf,
  requestFolders,
  stagingLeft,
} from "./pointerPartSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Pointer evidence files"));

const excerptOf = (owner: Item, feedbackId: string, key: string) =>
  `${owner.dir}/${evidenceOf(feedbackId, key)}/excerpt.json`;

const plain = (owner: Item) => addFeedback(owner.id, { body: "Plain" });

/** The workspace with the owner's item.yaml failing to save. */
const failingSave = (ws: WorkspaceService, owner: Item): WorkspaceService => ({
  ...ws,
  writeYaml: (path, schema, value) =>
    path === `${owner.dir}/item.yaml`
      ? Effect.fail(new WorkspaceError({ message: "Disk full" }))
      : ws.writeYaml(path, schema, value),
});

describe("a request's files for the parts it points at", () => {
  it.live("copy a staged frame beside the excerpt; a bad or expired token saves none", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

      yield* ws.writeBytes("upload.jpg", jpeg);
      const token = yield* stagePointerFrame(yield* ws.abs("upload.jpg"));

      const { feedback } = yield* ask(owner, [
        partOf(b, { key: "seen", revision, timecode: 1, frame: token }),
        partOf(b, { key: "bad", revision, timecode: 1, frame: "../x" }),
        partOf(b, { key: "expired", revision, timecode: 2, frame: "0".repeat(32) }),
      ]);

      const at = (key: string) => evidenceOf(feedback.id, key);

      expect(feedback.pointerObservations?.map(({ evidence }) => evidence)).toStrictEqual([
        { excerpt: `${at("seen")}/excerpt.json`, frame: `${at("seen")}/frame.jpg` },
        { excerpt: `${at("bad")}/excerpt.json` },
        { excerpt: `${at("expired")}/excerpt.json` },
      ]);
      expect(yield* ws.peekBytes(yield* ws.abs(`${owner.dir}/${at("seen")}/frame.jpg`), 8)).toEqual(
        jpeg,
      );

      for (const key of ["bad", "expired"])
        expect(yield* ws.exists(`${owner.dir}/${at(key)}/frame.jpg`)).toBe(false);

      const stored = (yield* getItem(owner.id)).doc.feedback[0];

      expect(yield* stagingLeft(ws)).toStrictEqual([]);

      expect(stored?.pointers?.map(({ part }) => part)).toStrictEqual([
        { key: "seen", revision, timecode: 1 },
        { key: "bad", revision, timecode: 1 },
        { key: "expired", revision, timecode: 2 },
      ]);
    }),
  );

  it.live("a repeated request key keeps the first request and leaves no files for the second", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const one = [partOf(b, { key: "one", revision, timecode: 0 })];
      const two = [partOf(b, { key: "two", revision, timecode: 1 })];
      const first = yield* ask(owner, one, { requestKey: "same" });
      const admitted = yield* checkItemPointers(owner.id, two);

      const raced = yield* addFeedback(
        owner.id,
        { body: "Again", requestKey: "same", pointers: two },
        undefined,
        undefined,
        undefined,
        false,
        admitted,
      );

      yield* ws.remove(b.dir);
      const repeated = yield* ask(owner, one, { requestKey: "same" });

      expect([raced.duplicate, raced.feedback.id]).toStrictEqual([true, first.feedback.id]);
      expect([repeated.duplicate, repeated.feedback.id]).toStrictEqual([true, first.feedback.id]);
      expect(yield* requestFolders(ws, owner)).toStrictEqual([first.feedback.id]);
      expect(yield* ws.exists(excerptOf(owner, first.feedback.id, "one"))).toBe(true);
      expect(yield* stagingLeft(ws)).toStrictEqual([]);
    }),
  );

  it.live("a request that can't be saved takes back the files written for it", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const written: string[] = [];

      const error = yield* Effect.flip(
        ask(owner, [partOf(b, { key: "k", revision, timecode: 0 })]).pipe(
          Effect.provideService(Workspace, {
            ...failingSave(ws, owner),
            writeText: (path, text) =>
              Effect.andThen(
                Effect.sync(() => written.push(path)),
                ws.writeText(path, text),
              ),
          }),
        ),
      );

      expect(error.message).toBe("Disk full");
      expect(written.some((path) => path.endsWith("/k/excerpt.json"))).toBe(true);
      expect(yield* requestFolders(ws, owner)).toStrictEqual([]);
      expect(yield* stagingLeft(ws)).toStrictEqual([]);
      expect((yield* getItem(owner.id)).doc.feedback).toStrictEqual([]);
    }),
  );

  it.live("a request saved before its reread fails keeps its excerpt", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const file = `${owner.dir}/item.yaml`;
      const saved = yield* Ref.make(false);

      const error = yield* Effect.flip(
        ask(owner, [partOf(b, { key: "k", revision, timecode: 0 })]).pipe(
          Effect.provideService(Workspace, {
            ...ws,
            writeYaml: (path, schema, value) =>
              ws
                .writeYaml(path, schema, value)
                .pipe(Effect.tap(() => (path === file ? Ref.set(saved, true) : Effect.void))),
            readYaml: (path, schema) =>
              Effect.flatMap(Ref.get(saved), (after) =>
                after && path === file
                  ? Effect.fail(new WorkspaceError({ message: "Read failed" }))
                  : ws.readYaml(path, schema),
              ),
          }),
        ),
      );

      const [stored] = (yield* getItem(owner.id)).doc.feedback;

      expect(error.message).toBe("Read failed");
      expect(stored?.pointerObservations?.[0]?.evidence).toStrictEqual({
        excerpt: `${evidenceOf(stored!.id, "k")}/excerpt.json`,
      });
      expect(yield* ws.exists(excerptOf(owner, stored!.id, "k"))).toBe(true);
    }),
  );

  it.live("a request interrupted as it is saved keeps its excerpt", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const file = `${owner.dir}/item.yaml`;

      yield* interruptedAt((hold) =>
        ask(owner, [partOf(b, { key: "k", revision, timecode: 0 })]).pipe(
          Effect.provideService(Workspace, {
            ...ws,
            writeYaml: (path, schema, value) =>
              path === file
                ? Effect.andThen(ws.writeYaml(path, schema, value), hold)
                : ws.writeYaml(path, schema, value),
          }),
        ),
      );

      const [stored] = (yield* getItem(owner.id)).doc.feedback;

      expect(stored?.pointerObservations?.[0]?.evidence?.excerpt).toBe(
        `${evidenceOf(stored!.id, "k")}/excerpt.json`,
      );
      expect(yield* ws.exists(excerptOf(owner, stored!.id, "k"))).toBe(true);
    }),
  );

  it.live("a request interrupted while its files are taken back still loses them", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");

      yield* interruptedAt((hold) =>
        ask(owner, [partOf(b, { key: "k", revision, timecode: 0 })]).pipe(
          Effect.provideService(Workspace, {
            ...failingSave(ws, owner),
            remove: (path) =>
              path.startsWith(`${owner.dir}/edits/`)
                ? Effect.andThen(hold, ws.remove(path))
                : ws.remove(path),
          }),
        ),
      );

      expect(yield* requestFolders(ws, owner)).toStrictEqual([]);
      expect(yield* stagingLeft(ws)).toStrictEqual([]);
    }),
  );

  it.live("a new request whose id names another request's folder leaves that folder alone", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const pointers = [partOf(b, { key: "k", revision, timecode: 0 })];
      const first = yield* ask(owner, pointers);
      const before = yield* ws.readText(excerptOf(owner, first.feedback.id, "k"));
      const ids = yield* idsFrom(first.feedback.id);

      yield* Effect.flip(
        ask(owner, pointers).pipe(
          Effect.provideService(Crypto.Crypto, ids.crypto),
          Effect.provideService(Workspace, failingSave(ws, owner)),
        ),
      );

      expect(ids.unused()).toBe(0);
      expect(yield* requestFolders(ws, owner)).toStrictEqual([first.feedback.id]);
      expect(yield* ws.readText(excerptOf(owner, first.feedback.id, "k"))).toBe(before);
    }),
  );

  it.live("requests with and without parts never share an id, whichever came first", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item: b, revision } = yield* editable("B");
      const parted = (owner: Item) => ask(owner, [partOf(b, { key: "k", revision, timecode: 0 })]);

      for (const partsFirst of [false, true]) {
        const owner = yield* createItem({ title: "Owner" });
        const earlier = yield* (partsFirst ? parted : plain)(owner);
        const ids = yield* idsFrom(earlier.feedback.id);

        const later = yield* (partsFirst ? plain : parted)(owner).pipe(
          Effect.provideService(Crypto.Crypto, ids.crypto),
        );

        const stored = (yield* getItem(owner.id)).doc.feedback.map(({ id }) => id);
        const withParts = partsFirst ? earlier : later;

        expect(ids.unused()).toBe(0);
        expect(stored).toStrictEqual([earlier.feedback.id, later.feedback.id]);
        expect(later.feedback.id).not.toBe(earlier.feedback.id);
        expect(yield* ws.exists(excerptOf(owner, withParts.feedback.id, "k"))).toBe(true);
      }
    }),
  );

  it.live("a repeated request is a repeat even when its new id is the stored one's", () =>
    Effect.gen(function* () {
      const owner = yield* createItem({ title: "Owner" });
      const first = yield* addFeedback(owner.id, { body: "Once", requestKey: "same" });
      const ids = yield* idsFrom(first.feedback.id);

      const again = yield* addFeedback(owner.id, { body: "Once", requestKey: "same" }).pipe(
        Effect.provideService(Crypto.Crypto, ids.crypto),
      );

      expect([again.duplicate, again.feedback.id]).toStrictEqual([true, first.feedback.id]);
      expect((yield* getItem(owner.id)).doc.feedback).toHaveLength(1);
    }),
  );

  it.live("a request on a video named in another case keeps its parts' files in its folder", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      // macOS opens a folder by any case of its name; elsewhere OWNER is no item.
      const caseless = yield* ws.exists("items/OWNER/item.yaml");

      const sent = yield* Effect.result(
        addFeedback("OWNER", {
          body: "Like this",
          pointers: [partOf(b, { key: "k", revision, timecode: 0 })],
        }),
      );

      const kept = Result.isSuccess(sent)
        ? yield* ws.exists(excerptOf(owner, sent.success.feedback.id, "k"))
        : false;

      expect([Result.isSuccess(sent), kept]).toStrictEqual([caseless, caseless]);
    }),
  );

  it.live("two Unicode forms of a video's name lock it once, so a repeat is stored once", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "영상" });
      const decomposed = owner.id.normalize("NFD");
      const input = { body: "Once", requestKey: "same" };

      // macOS opens a folder by any Unicode form of its name; elsewhere the other form is no item.
      if (!(yield* ws.exists(`items/${decomposed}/item.yaml`))) {
        expect(yield* Effect.flip(addFeedback(decomposed, input))).toBeInstanceOf(NotFound);

        return;
      }

      const saving = yield* gate();
      const busy = yield* Deferred.make<void>();

      const first = yield* Effect.forkChild(
        addFeedback(owner.id, input).pipe(
          Effect.provideService(Workspace, {
            ...ws,
            writeYaml: (path, schema, value) =>
              path === `${owner.dir}/item.yaml`
                ? Effect.andThen(saving.hold, ws.writeYaml(path, schema, value))
                : ws.writeYaml(path, schema, value),
          }),
        ),
      );

      yield* saving.reached;

      const second = yield* Effect.forkChild(
        addFeedback(decomposed, input).pipe(
          Effect.provideService(Workspace, otherProcess(ws, Deferred.succeed(busy, undefined))),
        ),
      );

      yield* Effect.raceFirst(Effect.asVoid(Fiber.await(second)), Deferred.await(busy));
      yield* saving.release;
      const results = [yield* Fiber.join(first), yield* Fiber.join(second)];
      const stored = (yield* getItem(owner.id)).doc.feedback.map(({ id }) => id);

      expect(stored).toHaveLength(1);
      expect(results.map(({ feedback, duplicate }) => [feedback.id, duplicate])).toStrictEqual([
        [stored[0], undefined],
        [stored[0], true],
      ]);
    }),
  );

  it.live("a request on a video that doesn't exist writes nothing", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item: b, revision } = yield* editable("B");

      const error = yield* Effect.flip(
        addFeedback("nosuch", {
          body: "Like this",
          pointers: [partOf(b, { key: "k", revision, timecode: 0 })],
        }),
      );

      expect(error).toStrictEqual(new NotFound({ message: "Item not found: nosuch" }));
      expect(yield* ws.exists("items/nosuch")).toBe(false);
    }),
  );

  it.live("a request refused after the same request was stored returns the stored one", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const pointers = [partOf(b, { key: "k", revision, timecode: 0 })];
      const file = `${owner.dir}/item.yaml`;
      const stale = yield* Ref.make(true);

      yield* ws.copy(file, "before.yaml");
      const first = yield* ask(owner, pointers, { requestKey: "same" });

      yield* ws.remove(b.dir);

      const repeated = yield* ask(owner, pointers, { requestKey: "same" }).pipe(
        Effect.provideService(Workspace, {
          ...ws,
          readYaml: (path, schema) =>
            path === file
              ? Effect.flatMap(Ref.getAndSet(stale, false), (old) =>
                  ws.readYaml(old ? "before.yaml" : path, schema),
                )
              : ws.readYaml(path, schema),
        }),
      );

      expect([repeated.duplicate, repeated.feedback.id]).toStrictEqual([true, first.feedback.id]);
    }),
  );
});
