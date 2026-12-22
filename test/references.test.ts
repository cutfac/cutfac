// @effect-diagnostics strictEffectProvide:off
import { expect } from "bun:test";
import { join } from "node:path";

import { Effect, FileSystem } from "effect";

import { editImages } from "../src/core/editPrompt.ts";
import { Conflict, InvalidRequest, NotFound } from "../src/core/errors.ts";
import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import {
  addReferences,
  itemReferences,
  listReferences,
  type ReferenceStamp,
  removeReference,
} from "../src/core/references.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("references"));

/** A file outside the workspace, standing in for an upload's temporary copy. */
const upload = Effect.fnUntraced(function* (name: string, text = name) {
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-upload-" });
  const source = join(folder, name);

  yield* fs.writeFileString(source, text);

  return source;
});

const add = (id: string, files: ReadonlyArray<{ source: string; path: string }>) =>
  Effect.flatMap(getItem(id), (item) => addReferences(itemReferences(item), files));

const list = (id: string) =>
  Effect.flatMap(getItem(id), (item) => listReferences(itemReferences(item)));

/** Remove a reference as the board listed it, or with `stamp` for one listed earlier. */
const remove = (id: string, path: string, stamp?: ReferenceStamp) =>
  Effect.gen(function* () {
    const item = yield* getItem(id);
    const shown = (yield* listReferences(itemReferences(item))).find((r) => r.path === path);

    yield* removeReference(item, path, stamp ?? shown ?? { size: 0, mtime: 0 });
  });

it.live("keeps dropped files and folders, with a folder's structure, and lists them", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Launch" });

    const added = yield* add(item.id, [
      { source: yield* upload("logo.png"), path: "/logo.png" },
      { source: yield* upload("a.jpg"), path: "/photos/a.jpg" },
      { source: yield* upload("b.jpg"), path: "/photos/2024/b.jpg" },
      { source: yield* upload("DS_Store"), path: "/photos/.DS_Store" },
      { source: yield* upload("brief.md"), path: "./brief.md" },
    ]);

    expect(added).toEqual(["references/logo.png", "references/photos", "references/brief.md"]);
    expect(yield* ws.readText(`${item.dir}/references/photos/2024/b.jpg`)).toBe("b.jpg");

    const references = yield* list(item.id);

    expect(references.map(({ path, dir, files, kind }) => ({ path, dir, files, kind }))).toEqual([
      { path: "references/brief.md", dir: false, files: undefined, kind: undefined },
      { path: "references/logo.png", dir: false, files: undefined, kind: "image" },
      { path: "references/photos", dir: true, files: 2, kind: undefined },
    ]);

    expect((yield* getItem(item.id)).media).toEqual([]);
  }),
);

it.live("gives a name already taken a number, also within one drop", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Launch" });

    yield* add(item.id, [
      { source: yield* upload("logo.png"), path: "logo.png" },
      { source: yield* upload("a.jpg"), path: "photos/a.jpg" },
    ]);

    const added = yield* add(item.id, [
      { source: yield* upload("logo.png"), path: "logo.png" },
      { source: yield* upload("logo.png"), path: "logo.png" },
      { source: yield* upload("a.jpg"), path: "photos/a.jpg" },
      { source: yield* upload("README"), path: "README" },
    ]);

    expect(added).toEqual([
      "references/logo-2.png",
      "references/logo-3.png",
      "references/photos-2",
      "references/README",
    ]);
  }),
);

it.live("a name that differs only in case is taken too, so the first file stays", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Launch" });

    yield* add(item.id, [{ source: yield* upload("logo.png", "first"), path: "logo.png" }]);

    const added = yield* add(item.id, [
      { source: yield* upload("Logo.PNG", "second"), path: "Logo.PNG" },
    ]);

    expect(added).toEqual(["references/Logo-2.PNG"]);
    expect(yield* ws.readText(`${item.dir}/references/logo.png`)).toBe("first");
  }),
);

for (const mode of ["separate drops", "one batch", "a nested folder"]) {
  it.live(`preserves NFC and NFD filenames in ${mode}`, () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Launch" });
      const prefix = mode === "a nested folder" ? "photos/2024/" : "";
      const first = { source: yield* upload("first"), path: `${prefix}영상.png` };
      const second = { source: yield* upload("second"), path: first.path.normalize("NFD") };

      if (mode === "separate drops") {
        yield* add(item.id, [first]);
        yield* add(item.id, [second]);
      } else {
        yield* add(item.id, [first, second]);
      }

      const dir = `${item.dir}/references/${prefix}`;

      const files = yield* Effect.forEach(yield* ws.list(dir), (file) =>
        ws
          .readText(`${dir}${file.name}`)
          .pipe(Effect.map((text) => [file.name.normalize("NFC"), text])),
      );

      expect(Object.fromEntries(files)).toEqual({ "영상.png": "first", "영상-2.png": "second" });
    }),
  );
}

it.live("refuses a path that climbs out of the drop", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Launch" });
    const source = yield* upload("x.txt");

    const error = yield* Effect.flip(add(item.id, [{ source, path: "photos/../../x.txt" }]));

    expect(error).toBeInstanceOf(InvalidRequest);
  }),
);

it.live("removes one file or folder, and nothing outside the references", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Launch" });

    yield* add(item.id, [{ source: yield* upload("a.jpg"), path: "photos/a.jpg" }]);
    yield* remove(item.id, "references/photos");

    expect(yield* list(item.id)).toEqual([]);

    const escapes = [
      "references/../item.yaml",
      "item.yaml",
      "edits/frame.png",
      "references/photos/a.jpg",
    ];

    for (const path of escapes) {
      expect(yield* Effect.flip(remove(item.id, path))).toBeInstanceOf(InvalidRequest);
    }

    yield* remove(item.id, "references/gone.png");
  }),
);

// Regression: deleting a reference the user saw removed a different file put under its name since.
it.live("a reference replaced since it was listed stays, and one already gone is left so", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Launch" });

    yield* add(item.id, [{ source: yield* upload("logo.png", "old"), path: "logo.png" }]);
    const [seen] = yield* list(item.id);
    const file = `${item.dir}/references/logo.png`;
    yield* ws.writeText(file, "the new logo");

    const error = yield* Effect.flip(remove(item.id, "references/logo.png", seen));

    expect(error).toBeInstanceOf(Conflict);
    expect(yield* ws.readText(file)).toBe("the new logo");

    yield* ws.remove(file);
    yield* remove(item.id, "references/logo.png", seen);
    expect(yield* list(item.id)).toEqual([]);
  }),
);

// Regression: two processes adding at once both took the free name, and one file replaced the other.
it.live("two processes adding at once never take the same name", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Launch" });
    const other = Workspace.layer(ws.root);
    const names = Array.from({ length: 12 }, (_, n) => `shot-${n}.png`);

    const drop = (label: string) =>
      Effect.forEach(names, (name) =>
        Effect.map(upload(name, `${label} ${name}`), (source) => ({ source, path: name })),
      );

    const board = yield* drop("board");
    const agent = yield* drop("agent");

    yield* Effect.all([add(item.id, board), add(item.id, agent).pipe(Effect.provide(other))], {
      concurrency: "unbounded",
    });

    const listed = yield* list(item.id);

    expect(listed).toHaveLength(names.length * 2);
  }),
);

it.live("a request keeps the files attached to it, which must be references of the item", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Launch" });

    yield* add(item.id, [{ source: yield* upload("logo.png"), path: "logo.png" }]);

    const { feedback } = yield* addFeedback(item.id, {
      body: "Put the logo in",
      attachments: ["references/./logo.png"],
    });

    expect(feedback.attachments).toEqual(["references/logo.png"]);
    expect((yield* getItem(item.id)).doc.feedback[0]?.attachments).toEqual(["references/logo.png"]);

    for (const escape of ["item.yaml", "edits/frame.png"]) {
      const error = yield* Effect.flip(
        addFeedback(item.id, { body: "Use this", attachments: [escape] }),
      );

      expect(error).toBeInstanceOf(InvalidRequest);
    }

    const missing = yield* Effect.flip(
      addFeedback(item.id, { body: "Use this", attachments: ["references/gone.png"] }),
    );

    expect(missing).toBeInstanceOf(NotFound);
  }),
);

it.live("the agent sees the marked frame and the attached pictures that are still there", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Launch" });

    yield* add(item.id, [
      { source: yield* upload("logo.png"), path: "logo.png" },
      { source: yield* upload("gone.png"), path: "gone.png" },
      { source: yield* upload("brief.md"), path: "brief.md" },
    ]);

    const { feedback } = yield* addFeedback(item.id, {
      body: "Put the logo in",
      attachments: ["references/logo.png", "references/gone.png", "references/brief.md"],
    });

    yield* ws.writeText(`${item.dir}/edits/frame.png`, "frame");
    yield* remove(item.id, "references/gone.png");

    const marked = { ...feedback, context: { frame: "edits/frame.png" } };

    const images = yield* Effect.flatMap(getItem(item.id), (current) =>
      editImages(current, marked),
    );

    expect(images).toEqual([
      join(ws.root, item.dir, "edits/frame.png"),
      join(ws.root, item.dir, "references/logo.png"),
    ]);
  }),
);
