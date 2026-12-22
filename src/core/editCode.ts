import { Effect, Option } from "effect";

import { COMPOSITION_FILE } from "./composition.ts";
import { currentRevision, sourceFile } from "./compositionRevision.ts";
import { editDir } from "./editFiles.ts";
import type { WorkspaceError } from "./errors.ts";
import { HISTORY_DIR } from "./historyStore.ts";
import { ITEM_FILE, type Item } from "./itemRead.ts";
import { KEPT_FILE } from "./keptPointers.ts";
import { REFERENCES } from "./references.ts";
import { type Entry, Workspace } from "./workspace.ts";

const CUTFAC_OWN = new Set([
  ITEM_FILE,
  "planning.json",
  HISTORY_DIR,
  "edits",
  "review",
  KEPT_FILE,
  COMPOSITION_FILE,
  REFERENCES,
]);

const folded = (path: string) => path.normalize("NFC").toLowerCase();

/** Folders of installed packages, which the agent's tools rebuild rather than edit. */
const PACKAGES = "node_modules";

/** Larger than code gets; a bigger file is footage or a render, which the media history covers. */
const CODE_BYTES = 2 * 1024 * 1024;

/**
 * More than an item's code holds, in files or in bytes, as when renders leave frames in the folder;
 * past either, saving it all on every request would cost more than it saves.
 */
const CODE_FILES = 500;

const CODE_TOTAL_BYTES = 20 * 1024 * 1024;

/** Where a request keeps the item's code as it was when the request was made. */
const codeDir = (item: Item, feedbackId: string) => `${editDir(item, feedbackId)}/code`;

// Older code snapshots can contain a composition that wasn't saved as the request's draft.
const draftFile = (item: Item, feedbackId: string) =>
  `${editDir(item, feedbackId)}/before.composition.json`;

export const saveDraft = Effect.fnUntraced(function* (item: Item, feedbackId: string) {
  const ws = yield* Workspace;
  const source = sourceFile(item);

  if (yield* ws.exists(source)) {
    yield* ws.regularFile(source);
    yield* ws.copy(source, draftFile(item, feedbackId));
  }
});

export const restoreDraft = Effect.fnUntraced(function* (item: Item, feedbackId: string) {
  const ws = yield* Workspace;
  const before = draftFile(item, feedbackId);

  if ((yield* ws.exists(before)) && !(yield* ws.exists(sourceFile(item)))) {
    yield* ws.importFile(yield* ws.regularFile(before), sourceFile(item));
  }
});

interface Found {
  readonly path: string;
  readonly size: number;
}

/** The files under `root`, relative to it, leaving out the entries `skip` names and what's in them. */
const filesUnder = (
  root: string,
  skip: (path: string, entry: Entry) => boolean,
): Effect.Effect<Array<Found>, WorkspaceError, Workspace> =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const found: Array<Found> = [];

    const walk = (rel: string): Effect.Effect<void, WorkspaceError> =>
      Effect.gen(function* () {
        for (const entry of yield* ws.list(rel === "" ? root : `${root}/${rel}`)) {
          const path = rel === "" ? entry.name : `${rel}/${entry.name}`;

          if (CUTFAC_OWN.has(folded(path)) || skip(path, entry)) continue;

          if (entry.dir) {
            if (Option.isSome(yield* ws.onDisk(`${root}/${path}`))) yield* walk(path);
          } else found.push({ path, size: entry.size });
        }
      });

    yield* walk("");

    return found;
  });

/**
 * Save the agent's code as it is now beside the request's "before" media, so putting the media
 * back can put the code back with it.
 */
export const saveCode = (item: Item, feedbackId: string) =>
  saveCodeTo(item, codeDir(item, feedbackId));

/**
 * Save the agent's code as it is now in `dir`: every file in the item but its media and Cutfac's
 * own. An item holding more than code does saves none.
 */
export const saveCodeTo = Effect.fnUntraced(function* (item: Item, dir: string) {
  const media = new Set(item.media.map((m) => m.name));

  const files = yield* filesUnder(
    item.dir,
    (path, entry) =>
      media.has(path) || entry.name === PACKAGES || (!entry.dir && entry.size > CODE_BYTES),
  );

  const bytes = files.reduce((total, file) => total + file.size, 0);

  if (files.length > CODE_FILES || bytes > CODE_TOTAL_BYTES) return;

  yield* copyCode(files, item.dir, dir);
});

/**
 * Put the agent's code back as the request found it. Files the request added stay, since Cutfac
 * never deletes what it didn't save; a request made before code was saved puts back nothing.
 */
export const restoreCode = (item: Item, feedbackId: string) =>
  restoreCodeFrom(item, codeDir(item, feedbackId));

/**
 * Put the agent's code back as `saveCodeTo` saved it in `dir`; nothing when none was saved. Code
 * saved by older versions can hold Cutfac's own files, such as the plan, which stay as they are now.
 */
export const restoreCodeFrom = Effect.fnUntraced(function* (item: Item, dir: string) {
  const ws = yield* Workspace;

  if (!(yield* ws.exists(dir))) return;
  const film = yield* currentRevision(item);
  const assets = new Set(item.media.map((m) => folded(m.name)));

  if (Option.isSome(film)) {
    assets.add(folded(film.value.film.output));

    for (const src of Object.keys(film.value.assets)) assets.add(folded(src));
  }

  const files = yield* filesUnder(dir, (path) => assets.has(folded(path)));

  yield* copyCode(files, dir, item.dir);
});

const copyCode = Effect.fnUntraced(function* (files: readonly Found[], from: string, to: string) {
  const ws = yield* Workspace;
  const folders = new Set<string>();

  for (const { path } of files) {
    const source = `${from}/${path}`;

    if (Option.isNone(yield* ws.onDisk(source))) continue;
    const dest = `${to}/${path}`;
    const folder = dest.slice(0, dest.lastIndexOf("/"));

    if (!folders.has(folder)) {
      yield* ws.safeDirectory(folder);
      folders.add(folder);
    }

    yield* ws.importFile(yield* ws.regularFile(source), dest);
  }
});
