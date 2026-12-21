import { describe, expect } from "bun:test";

import { Effect, FileSystem } from "effect";
import { TestClock } from "effect/testing";

import { Conflict, InvalidRequest, NotFound } from "../src/core/errors.ts";
import { addFeedback, createItem, updateItem } from "../src/core/items.ts";
import type { ItemPointer } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Pointers"));

const to = (id: string, created?: string): ItemPointer => ({
  kind: "item",
  item: created === undefined ? { id } : { id, created },
});

const attach = (owner: string, pointers: ReadonlyArray<ItemPointer>) =>
  Effect.map(addFeedback(owner, { body: "Use these", pointers }), ({ feedback }) => feedback);

const refusal = (owner: string, pointers: ReadonlyArray<ItemPointer>) =>
  Effect.flip(attach(owner, pointers));

describe("attached videos", () => {
  it.effect("are kept once each, where first sent, with their creation time and title", () =>
    Effect.gen(function* () {
      const owner = yield* createItem({ title: "Owner" });

      yield* TestClock.adjust("1 minute");
      const alpha = yield* createItem({ title: "Alpha" });

      yield* TestClock.adjust("1 minute");
      const beta = yield* createItem({ title: "Beta" });

      const feedback = yield* attach(owner.id, [
        to(beta.id),
        to(alpha.id, alpha.doc.created),
        to(beta.id, beta.doc.created),
      ]);

      expect([feedback.pointers, feedback.pointerObservations]).toStrictEqual([
        [to(beta.id, beta.doc.created), to(alpha.id, alpha.doc.created)],
        [
          { id: beta.id, title: "Beta" },
          { id: alpha.id, title: "Alpha" },
        ],
      ]);

      const plain = yield* attach(owner.id, []);

      expect(Object.keys(plain)).not.toContain("pointers");
      expect(Object.keys(plain)).not.toContain("pointerObservations");
    }),
  );

  it.effect("know a folder by the Unicode spellings its disk opens, as the list spells it", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const video = yield* createItem({ title: "비디오" });
      const decomposed = video.id.normalize("NFD");
      const scene = `${video.id}/edits/scenes/abcdef12/1`;

      yield* ws.writeText(`items/${scene}/item.yaml`, "title: Scene 1\n");

      // macOS opens a folder by either Unicode form of its name; Linux only by the stored one.
      if (!(yield* ws.exists(`items/${decomposed}/item.yaml`))) {
        const notFound = new NotFound({ message: `Attached video not found: ${decomposed}` });

        expect(yield* refusal(owner.id, [to(video.id), to(decomposed)])).toStrictEqual(notFound);
        expect(yield* refusal(video.id, [to(decomposed)])).toStrictEqual(notFound);

        return;
      }

      expect((yield* attach(owner.id, [to(decomposed), to(video.id)])).pointers).toStrictEqual([
        to(video.id, video.doc.created),
      ]);
      expect(yield* refusal(video.id, [to(decomposed)])).toStrictEqual(
        new InvalidRequest({
          message: `A request can't attach the video it is about: ${decomposed}`,
        }),
      );
      expect(yield* refusal(scene, [to(decomposed)])).toStrictEqual(
        new InvalidRequest({
          message: `A scene's request can't attach the video the scene is from: ${decomposed}`,
        }),
      );
    }),
  );

  it.effect("take finished, archived, pre-creation-time and dot-folder videos", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const done = yield* createItem({ title: "Done" });
      const archived = yield* createItem({ title: "Archived" });

      yield* updateItem(done.id, { status: "done" });
      yield* updateItem(archived.id, { status: "archived" });
      yield* ws.writeText("items/legacy/item.yaml", "title: Legacy\n");
      yield* ws.writeText("items/.hidden/video/item.yaml", "title: Hidden\n");

      const feedback = yield* attach(owner.id, [
        to(done.id),
        to(archived.id),
        to("legacy"),
        to(".hidden/video"),
      ]);

      expect([feedback.pointers, feedback.pointerObservations?.at(-1)]).toStrictEqual([
        [
          to(done.id, done.doc.created),
          to(archived.id, archived.doc.created),
          to("legacy"),
          to(".hidden/video"),
        ],
        { id: ".hidden/video", title: "Hidden" },
      ]);
    }),
  );

  it.effect("refuse the video itself, or the one a scene is from, named in another case", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const clip = yield* createItem({ title: "Clip" });
      const others = yield* Effect.forEach(["A", "B", "C", "D"], (title) => createItem({ title }));
      const scene = "OWNER/edits/scenes/abcdef12/1";

      yield* ws.writeText(
        `items/${owner.id}/edits/scenes/abcdef12/1/item.yaml`,
        "title: Scene 1\n",
      );

      // macOS opens a folder by any case of its name; elsewhere OWNER and CLIP are no items.
      if (!(yield* ws.exists("items/OWNER/item.yaml"))) {
        expect(yield* refusal(owner.id, [to("CLIP")])).toStrictEqual(
          new NotFound({ message: "Attached video not found: CLIP" }),
        );

        return;
      }

      const fiveVideos = [clip, ...others].map((item) => to(item.id));

      expect((yield* attach(owner.id, [to("CLIP"), ...fiveVideos])).pointers).toStrictEqual(
        [clip, ...others].map((item) => to(item.id, item.doc.created)),
      );
      expect(yield* refusal("OWNER", [to(owner.id)])).toStrictEqual(
        new InvalidRequest({
          message: `A request can't attach the video it is about: ${owner.id}`,
        }),
      );
      expect(yield* refusal(scene, [to(owner.id)])).toStrictEqual(
        new InvalidRequest({
          message: `A scene's request can't attach the video the scene is from: ${owner.id}`,
        }),
      );
    }),
  );

  it.effect("refuse one video sent as two, more than five videos, and more than twenty ids", () =>
    Effect.gen(function* () {
      const owner = yield* createItem({ title: "Owner" });

      const videos = yield* Effect.forEach(["A", "B", "C", "D", "E", "F"], (title) =>
        createItem({ title }),
      );

      const ids = videos.map((video) => video.id);
      const [first = ""] = ids;

      expect(
        yield* refusal(owner.id, [
          to(first, "2020-01-01T00:00:00.000Z"),
          to(first, "2021-01-01T00:00:00.000Z"),
        ]),
      ).toStrictEqual(
        new InvalidRequest({
          message: `Attached video ${first} was sent twice as two different videos`,
        }),
      );

      const five = ids.slice(0, 5).map((id) => to(id));

      expect((yield* attach(owner.id, [...five, to(first)])).pointers).toHaveLength(5);
      expect(
        yield* refusal(
          owner.id,
          ids.map((id) => to(id)),
        ),
      ).toStrictEqual(new InvalidRequest({ message: "A request can attach up to 5 videos" }));
      expect(
        yield* refusal(
          owner.id,
          Array.from({ length: 21 }, (_, index) => to(`gone-${index}`)),
        ),
      ).toStrictEqual(new InvalidRequest({ message: "A request can attach up to 5 videos" }));
    }),
  );

  it.effect("refuse an id no folder can have, the video itself, and the one a scene is from", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const scene = `${owner.id}/edits/scenes/abcdef12/1`;

      yield* ws.writeText(`items/${scene}/item.yaml`, "title: Scene 1\n");

      for (const id of ["../outside", "a\0b", "x".repeat(256)]) {
        expect(yield* refusal(owner.id, [to(id)])).toStrictEqual(
          new InvalidRequest({ message: `Not an item id: ${id}` }),
        );
      }

      expect(yield* refusal(owner.id, [to(owner.id)])).toStrictEqual(
        new InvalidRequest({
          message: `A request can't attach the video it is about: ${owner.id}`,
        }),
      );
      expect(yield* refusal(scene, [to(owner.id)])).toStrictEqual(
        new InvalidRequest({
          message: `A scene's request can't attach the video the scene is from: ${owner.id}`,
        }),
      );
    }),
  );

  it.effect(
    "find no video that is gone, linked, or removed while read; name an unreadable one",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const fs = yield* FileSystem.FileSystem;
        const owner = yield* createItem({ title: "Owner" });
        const real = yield* createItem({ title: "Real" });
        const vanishing = yield* createItem({ title: "Vanishing" });

        yield* ws.mkdir("items/linked");
        yield* fs.symlink(
          yield* ws.abs(`${real.dir}/item.yaml`),
          yield* ws.abs("items/linked/item.yaml"),
        );
        yield* ws.writeText(
          "items/broken/item.yaml",
          "title: Broken\nnotes: private words\nfeedback: [\n",
        );

        const removedWhileRead = refusal(owner.id, [to(vanishing.id)]).pipe(
          Effect.provideService(Workspace, {
            ...ws,
            readYaml: (path, schema) =>
              path === `${vanishing.dir}/item.yaml`
                ? Effect.andThen(ws.remove(vanishing.dir), ws.readYaml(path, schema))
                : ws.readYaml(path, schema),
            readText: (path) =>
              path === `${vanishing.dir}/item.yaml`
                ? Effect.andThen(ws.remove(vanishing.dir), ws.readText(path))
                : ws.readText(path),
          }),
        );

        for (const id of ["gone", "linked"]) {
          expect(yield* refusal(owner.id, [to(id)])).toStrictEqual(
            new NotFound({ message: `Attached video not found: ${id}` }),
          );
        }

        expect(yield* removedWhileRead).toStrictEqual(
          new NotFound({ message: `Attached video not found: ${vanishing.id}` }),
        );
        expect(yield* refusal(owner.id, [to("broken")])).toStrictEqual(
          new InvalidRequest({
            message: "Attached video broken can't be read; remove it from the request",
          }),
        );
      }),
  );

  it.effect("look at nothing behind a linked folder, even one outside the workspace", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const fs = yield* FileSystem.FileSystem;
      const owner = yield* createItem({ title: "Owner" });
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-outside-" });
      const link = yield* ws.abs("items/group");
      const looked: string[] = [];
      const note = (path: string) => Effect.sync(() => looked.push(path));

      yield* fs.makeDirectory(`${outside}/video`);
      yield* fs.writeFileString(`${outside}/video/item.yaml`, "title: Outside\n");
      yield* fs.symlink(outside, link);

      const watched = FileSystem.make({
        ...fs,
        access: (path, options) => Effect.andThen(note(path), fs.access(path, options)),
        open: (path, options) => Effect.andThen(note(path), fs.open(path, options)),
        readDirectory: (path, options) =>
          Effect.andThen(note(path), fs.readDirectory(path, options)),
        readFile: (path) => Effect.andThen(note(path), fs.readFile(path)),
        realPath: (path) => Effect.andThen(note(path), fs.realPath(path)),
        stat: (path) => Effect.andThen(note(path), fs.stat(path)),
      });

      const refused = yield* refusal(owner.id, [to("group/video")]).pipe(
        // A second Workspace over the same folder, so it holds the watched FileSystem.
        // @effect-diagnostics-next-line strictEffectProvide:off
        Effect.provide(Workspace.layer(ws.root)),
        Effect.provideService(FileSystem.FileSystem, watched),
      );

      const behind = [link, outside, yield* fs.realPath(outside)];

      expect(refused).toStrictEqual(
        new NotFound({ message: "Attached video not found: group/video" }),
      );
      expect(looked).toContain(yield* ws.abs(`${owner.dir}/item.yaml`));
      expect(
        looked.filter((path) =>
          behind.some((start) => path === start || path.startsWith(`${start}/`)),
        ),
      ).toStrictEqual([]);
    }),
  );

  it.effect("conflict with a folder that holds another video since it was picked", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const owner = yield* createItem({ title: "Owner" });
      const picked = yield* createItem({ id: "clip", title: "Clip" });

      yield* ws.remove(picked.dir);
      yield* TestClock.adjust("1 minute");
      yield* createItem({ id: "clip", title: "Clip" });

      expect(yield* refusal(owner.id, [to("clip", picked.doc.created)])).toStrictEqual(
        new Conflict({
          message:
            "Attached video clip is now a different video in the same folder. Pick it again before sending.",
        }),
      );
    }),
  );
});
