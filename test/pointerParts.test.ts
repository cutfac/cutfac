import { describe, expect } from "bun:test";

import { Effect, Option, Ref, Schema } from "effect";

import { resolveAnchor } from "../src/core/clipSelection.ts";
import { currentRevision } from "../src/core/compositionRevision.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { fromYamlString } from "../src/core/configText.ts";
import { Conflict, InvalidRequest } from "../src/core/errors.ts";
import { byteLength } from "../src/core/fileName.ts";
import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import {
  ask,
  editable,
  evidenceOf,
  excerptAt,
  film,
  filmOf,
  partOf,
  refusal,
  scene,
  snapshot,
  whole,
} from "./pointerPartSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Pointer parts"));

const longCaption = (n: number) => ({
  id: `t${n}`,
  kind: "text" as const,
  text: "x".repeat(600),
  size: 4,
  color: "#ffffff",
  x: 80,
  y: 45,
});

const logo = (id: string, src: string) => ({
  id,
  kind: "image" as const,
  src,
  x: 80,
  y: 45,
  width: 40,
  height: 40,
});

describe("parts of another video in a request", () => {
  it.live("keep two parts and the whole video in order, each with its excerpt", () =>
    Effect.gen(function* () {
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const box = { at: 0.5, x: 0.1, y: 0.1, w: 0.5, h: 0.5 };

      const { feedback } = yield* ask(owner, [
        partOf(b, { key: "range", revision, timecode: 1.5, end: 2.5 }),
        whole(b),
        partOf(b, { key: "box", revision, region: box }),
      ]);

      const ranged = { key: "range", revision, timecode: 1.5, end: 2.5 };

      expect(feedback.pointers).toStrictEqual([
        { ...whole(b), part: ranged },
        whole(b),
        { ...whole(b), part: { key: "box", revision, region: box } },
      ]);

      const [first, all, boxed] = feedback.pointerObservations ?? [];
      const folder = evidenceOf(feedback.id, "range");

      expect(all).toStrictEqual({ id: b.id, title: "B" });
      expect(first).toMatchObject({
        id: b.id,
        title: "B",
        key: "range",
        opened: revision,
        frames: { from: 45, until: 75 },
      });
      expect(first?.evidence).toStrictEqual({ excerpt: `${folder}/excerpt.json` });
      expect(boxed).toMatchObject({ key: "box", frames: { from: 15, until: 16 } });
      expect(Option.map(resolveAnchor(film, first!.anchor!), ({ range }) => range)).toStrictEqual(
        Option.some({ from: 45, until: 75 }),
      );

      const excerpt = yield* excerptAt(owner, `${folder}/excerpt.json`);

      expect(excerpt).toMatchObject({
        item: b.id,
        title: "B",
        revision,
        frames: { from: 45, until: 75 },
        assetsRelativeTo: b.dir,
        truncated: false,
      });
      expect(
        excerpt.scenes.map((entry) => [entry.index, entry.from, entry.until, entry.scene.id]),
      ).toStrictEqual([
        [1, 30, 60, "scene-02"],
        [2, 60, 90, "scene-03"],
      ]);

      const boxExcerpt = yield* excerptAt(owner, `${evidenceOf(feedback.id, "box")}/excerpt.json`);

      expect(boxExcerpt.scenes.map((entry) => entry.scene.id)).toStrictEqual(["scene-01"]);
    }),
  );

  it.live(
    "refuse a repeated part, six attachments, an MP4-only video and a part past the end",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const owner = yield* createItem({ title: "Owner" });
        const { item: b, revision } = yield* editable("B");
        const clip = yield* createItem({ title: "Clip" });
        const at = (key: string, timecode = 0) => partOf(b, { key, revision, timecode });

        yield* ws.writeBytes(`${clip.dir}/Clip.mp4`, new Uint8Array([0, 0, 0, 24]));

        expect(yield* refusal(owner, [at("same"), at("same", 1)])).toStrictEqual(
          new InvalidRequest({ message: "Attachment same was sent twice" }),
        );

        for (const six of [
          ["1", "2", "3", "4", "5", "6"].map((key) => at(key)),
          [whole(b), ...["1", "2", "3", "4", "5"].map((key) => at(key))],
        ]) {
          expect(yield* refusal(owner, six)).toStrictEqual(
            new InvalidRequest({ message: "A request can attach up to 5 videos" }),
          );
        }

        expect(
          yield* refusal(owner, [partOf(clip, { key: "k", revision: "r", timecode: 0 })]),
        ).toStrictEqual(
          new InvalidRequest({ message: "Only an editable video can be pointed at in part: Clip" }),
        );

        for (const outside of [
          at("late", 3),
          partOf(b, { key: "box", revision, region: { at: 4, x: 0, y: 0, w: 1, h: 1 } }),
        ]) {
          expect(yield* refusal(owner, [outside])).toStrictEqual(
            new InvalidRequest({ message: "That part is outside B" }),
          );
        }

        expect(yield* ws.exists(`${owner.dir}/edits`)).toBe(false);
        expect((yield* ask(owner, [whole(clip)])).feedback.pointers).toStrictEqual([whole(clip)]);
      }),
  );

  it.live("refuse a part keyed like a whole video in the same request", () =>
    Effect.gen(function* () {
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");

      expect(
        yield* refusal(owner, [whole(b), partOf(b, { key: b.id, revision, timecode: 0 })]),
      ).toStrictEqual(new InvalidRequest({ message: `Attachment ${b.id} was sent twice` }));
    }),
  );

  it.live("refuse two parts whose keys differ only in case, before writing either", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");

      expect(
        yield* refusal(owner, [
          partOf(b, { key: "A", revision, timecode: 0 }),
          partOf(b, { key: "a", revision, timecode: 1 }),
        ]),
      ).toStrictEqual(
        new InvalidRequest({ message: "Attached parts A and a differ only in case" }),
      );
      expect(yield* ws.exists(`${owner.dir}/edits`)).toBe(false);
    }),
  );

  it.live("conflict with an unknown version, and with the live film while versions are made", () =>
    Effect.gen(function* () {
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision: older } = yield* editable("B");
      const changed = filmOf(scene("scene-01", "#999999"), scene("scene-02", "#222222"));
      const current = yield* saveFilm(b, changed, older);

      expect(
        yield* refusal(owner, [partOf(b, { key: "k", revision: "gone", timecode: 0 })]),
      ).toStrictEqual(
        new Conflict({
          message: "That version of B can't be opened anymore. Drag the part again.",
        }),
      );

      yield* addFeedback(b.id, { body: "Make three", variants: 3 });

      expect(
        yield* refusal(owner, [partOf(b, { key: "k", revision: current, timecode: 0 })]),
      ).toStrictEqual(
        new Conflict({
          message: "B is making versions right now. Drag the part again after one is picked.",
        }),
      );

      const { feedback } = yield* ask(owner, [
        partOf(b, { key: "k", revision: older, timecode: 0 }),
      ]);

      expect(feedback.pointerObservations).toMatchObject([{ key: "k", opened: older }]);
    }),
  );

  it.live("refuse a part of a video whose film can't be read, even from a saved version", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");

      yield* ws.writeText(`${b.dir}/composition.json`, "{ not json");

      expect(yield* refusal(owner, [partOf(b, { key: "k", revision, timecode: 0 })])).toStrictEqual(
        new InvalidRequest({ message: "Only an editable video can be pointed at in part: B" }),
      );
    }),
  );

  it.live("conflict with a video whose folder holds another one by the time its film is read", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const file = `${b.dir}/item.yaml`;
      const replaced = yield* Ref.make(false);

      const replaceOnce = Effect.flatMap(Ref.getAndSet(replaced, true), (done) =>
        done ? Effect.void : ws.writeText(file, "title: B\ncreated: 2030-01-01T00:00:00.000Z\n"),
      );

      const refused = yield* refusal(owner, [partOf(b, { key: "k", revision, timecode: 0 })]).pipe(
        Effect.provideService(Workspace, {
          ...ws,
          readYaml: (path, schema) =>
            ws
              .readYaml(path, schema)
              .pipe(Effect.tap(() => (path === file ? replaceOnce : Effect.void))),
          readText: (path) =>
            ws.readText(path).pipe(Effect.tap(() => (path === file ? replaceOnce : Effect.void))),
        }),
      );

      expect(refused).toStrictEqual(
        new Conflict({
          message: `Attached video ${b.id} is now a different video in the same folder. Pick it again before sending.`,
        }),
      );
    }),
  );

  it.live("read a saved version and the unsaved live film without writing under the source", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const created = yield* createItem({ title: "B" });
      const withLogo = scene("scene-01", "#111111", [logo("logo", "look.png")]);

      yield* ws.writeBytes(`${created.dir}/look.png`, new Uint8Array([1, 2, 3]));

      const older = yield* saveFilm(
        created,
        filmOf(withLogo, scene("scene-02", "#222222")),
        undefined,
      );

      yield* ws.writeBytes(`${created.dir}/look.png`, new Uint8Array([4, 5, 6, 7]));
      yield* ws.writeBytes(`${created.dir}/fresh.png`, new Uint8Array([8, 9]));

      const unsaved = filmOf(
        scene("scene-01", "#777777", [logo("logo", "look.png"), logo("fresh", "fresh.png")]),
      );

      yield* ws.writeText(`${created.dir}/composition.json`, JSON.stringify(unsaved));
      const live = Option.getOrThrow(yield* currentRevision(created)).revision;
      const b = yield* getItem(created.id);
      const before = yield* snapshot(b.dir);

      const { feedback } = yield* ask(owner, [
        partOf(b, { key: "old", revision: older, timecode: 0, end: 1 }),
        partOf(b, { key: "now", revision: live, region: { at: 0.5, x: 0, y: 0, w: 1, h: 1 } }),
      ]);

      expect(yield* snapshot(b.dir)).toStrictEqual(before);

      const [old, now] = feedback.pointerObservations ?? [];
      const excerpt = yield* excerptAt(owner, old!.evidence!.excerpt);
      const [first] = excerpt.scenes;
      const current = yield* excerptAt(owner, now!.evidence!.excerpt);

      expect(now?.opened).toBe(live);
      expect(current.scenes[0]?.scene.layers.map((layer) => layer.id)).toStrictEqual([
        "logo",
        "fresh",
      ]);
      expect(old?.opened).not.toBe(older);
      expect(excerpt.revision).toBe(old!.opened!);
      expect(first?.scene.background).toBe("#111111");
      expect(first?.scene.layers[0]).toMatchObject({
        src: expect.stringMatching(/^history\/compositions\/assets\/[0-9a-f]{64}\.png$/),
      });
    }),
  );

  it.live("drop scenes from the end of an excerpt past 512 KiB", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const long = yield* createItem({ title: "Long" });
      const layers = Array.from({ length: 24 }, (_, n) => longCaption(n));

      const big = filmOf(
        ...Array.from({ length: 30 }, (_, n) => scene(`s${n}`, "#000000", layers)),
      );

      yield* ws.writeText(`${long.dir}/composition.json`, JSON.stringify(big));
      const { revision } = Option.getOrThrow(yield* currentRevision(long));

      const { feedback } = yield* ask(owner, [
        partOf(long, { key: "all", revision, timecode: 0, end: 30 }),
      ]);

      const path = `${owner.dir}/${evidenceOf(feedback.id, "all")}/excerpt.json`;
      const saved = yield* ws.readText(path);
      const excerpt = yield* excerptAt(owner, `${evidenceOf(feedback.id, "all")}/excerpt.json`);
      const kept = excerpt.scenes.map(({ index }) => index);

      expect(byteLength(saved)).toBeLessThanOrEqual(512 * 1024);
      expect(excerpt.truncated).toBe(true);
      expect(kept.length).toBeGreaterThan(0);
      expect(kept.length).toBeLessThan(30);
      expect(kept).toStrictEqual(kept.map((_, index) => index));
    }),
  );

  it.live("refuse a part whose excerpt passes 512 KiB even without scenes", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("가".repeat(180_000));

      expect(yield* refusal(owner, [partOf(b, { key: "k", revision, timecode: 0 })])).toStrictEqual(
        new InvalidRequest({ message: "That part is too large to keep with the request" }),
      );
      expect(yield* ws.exists(`${owner.dir}/edits`)).toBe(false);
    }),
  );

  it.live("an app from before parts reads a stored part as its whole video", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");

      yield* ask(owner, [partOf(b, { key: "k", revision, timecode: 0 }), whole(b)]);

      const StageOnePointer = Schema.Struct({
        kind: Schema.Literal("item"),
        item: Schema.Struct({ id: Schema.NonEmptyString, created: Schema.optional(Schema.String) }),
      });

      const StageOneDoc = Schema.Struct({
        feedback: Schema.Array(
          Schema.Struct({
            pointers: Schema.optional(Schema.Array(StageOnePointer)),
            pointerObservations: Schema.optional(
              Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
            ),
          }),
        ),
      });

      const text = yield* ws.readText(`${owner.dir}/item.yaml`);
      const read = yield* Schema.decodeEffect(fromYamlString(StageOneDoc))(text);

      expect(read.feedback).toStrictEqual([
        {
          pointers: [whole(b), whole(b)],
          pointerObservations: [
            { id: b.id, title: "B" },
            { id: b.id, title: "B" },
          ],
        },
      ]);
    }),
  );
});
