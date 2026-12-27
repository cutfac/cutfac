import { Effect, FileSystem, Path, Schema } from "effect";

import { InvalidRequest, itemNotFoundMessage, NotFound, type WorkspaceError } from "./errors.ts";
import { MAX_FILE_NAME_BYTES, byteLength } from "./fileName.ts";
import { textRevision } from "./itemRevision.ts";
import { type MediaFile, toMediaFiles } from "./media.ts";
import { ItemDoc, StoredItemStatus, WorkspaceConfig } from "./schema.ts";
import { Workspace, type WorkspaceService, decodeYaml } from "./workspace.ts";
import { regularWorkspaceFile } from "./workspaceFiles.ts";
import { CONFIG_FILE, fileFailure } from "./workspaceRoot.ts";

export const ITEM_FILE = "item.yaml";

const SKIP_DIRS = new Set(["node_modules", "review", "frames", "raw", "edits", "history"]);

const MAX_DEPTH = 4;

export interface Item {
  readonly id: string;
  /** Workspace-relative folder. */
  readonly dir: string;
  readonly doc: ItemDoc;
  /** The token of the item.yaml text `doc` was decoded from. */
  readonly revision: string;
  readonly media: ReadonlyArray<MediaFile>;
  /** Markdown files in the item folder, by name. */
  readonly docs: ReadonlyArray<string>;
  /** Latest mtime of anything directly in the folder, in epoch milliseconds. */
  readonly updatedAt: number;
}

export const itemDir = (ws: WorkspaceService, id: string) => `${ws.config.paths.items}/${id}`;

/** item.yaml as earlier versions also wrote it, with their statuses and a separate caption. */
const StoredItemDoc = Schema.Struct({
  ...ItemDoc.fields,
  status: StoredItemStatus.pipe(Schema.withDecodingDefault(Effect.succeed("drafting"))),
  caption: Schema.optional(Schema.String),
});

/** Moves what earlier versions kept in fields of their own to where it lives now. */
export function upgradeItemDoc({ caption, ...doc }: typeof StoredItemDoc.Type): ItemDoc {
  const kept = caption?.trim() ?? "";

  if (kept === "") return doc;

  const moved = `Caption: ${kept}`;

  return { ...doc, notes: doc.notes === undefined ? moved : `${doc.notes}\n\n${moved}` };
}

/** An item id is a `/`-separated path under the items folder, such as `hooks/first-try`. */
export const isItemId = (id: string) =>
  !id.includes("\\") &&
  !id.includes("\0") &&
  id
    .split("/")
    .every(
      (segment) =>
        segment !== "" &&
        segment !== "." &&
        segment !== ".." &&
        byteLength(segment) <= MAX_FILE_NAME_BYTES,
    );

export const checkItemId = (id: string) =>
  isItemId(id)
    ? Effect.void
    : Effect.fail(new InvalidRequest({ message: `Not an item id: ${id}` }));

export const verifyWorkspaceItem = Effect.fn("items.verifyWorkspaceItem")(function* (
  root: string,
  id: string,
) {
  yield* checkItemId(id);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const configFile = yield* Effect.firstSuccessOf([
    regularWorkspaceFile(root, CONFIG_FILE),
    regularWorkspaceFile(root, "factory.yaml"),
  ]);

  const configName = path.basename(configFile);

  const text = yield* fs
    .readFileString(configFile)
    .pipe(Effect.mapError(fileFailure("read", configName)));

  const config = yield* decodeYaml(configName, text, WorkspaceConfig);
  yield* regularWorkspaceFile(root, `${config.paths.items}/${id}/${ITEM_FILE}`);
});

/** Walk the items root; an item is any folder with item.yaml, and other folders group items. */
export const listItemIds = Effect.fn("items.listItemIds")(function* () {
  const ws = yield* Workspace;
  const root = ws.config.paths.items;
  const ids: string[] = [];

  const walk = (rel: string, depth: number): Effect.Effect<void, WorkspaceError> =>
    Effect.gen(function* () {
      const entries = yield* ws.list(rel);

      if (rel !== root && entries.some((entry) => entry.name === ITEM_FILE)) {
        ids.push(rel.slice(root.length + 1));

        return;
      }

      if (depth > MAX_DEPTH) return;

      for (const entry of entries) {
        if (entry.dir && !SKIP_DIRS.has(entry.name)) yield* walk(`${rel}/${entry.name}`, depth + 1);
      }
    });

  yield* walk(root, 0);

  return ids.toSorted((a, b) => a.localeCompare(b));
});

export const requireItemDir = Effect.fn("items.requireItemDir")(function* (id: string) {
  const ws = yield* Workspace;
  yield* checkItemId(id);
  const dir = itemDir(ws, id);

  if (!(yield* ws.exists(`${dir}/${ITEM_FILE}`))) {
    return yield* new NotFound({ message: itemNotFoundMessage(id) });
  }

  return dir;
});

export const getItem = Effect.fn("items.getItem")(function* (id: string) {
  const ws = yield* Workspace;
  const dir = yield* requireItemDir(id);
  const entries = yield* ws.list(dir);
  const media = toMediaFiles(entries);

  const docs = entries.flatMap((entry) =>
    !entry.dir && entry.name.endsWith(".md") ? [entry.name] : [],
  );

  const updatedAt = Math.max(0, ...entries.map((entry) => entry.mtime));
  const file = `${dir}/${ITEM_FILE}`;
  const text = yield* ws.readText(file);
  const doc = upgradeItemDoc(yield* decodeYaml(file, text, StoredItemDoc));
  const revision = yield* textRevision(text);
  const item: Item = { id, dir, doc, revision, media, docs, updatedAt };

  return item;
});

export const listItems = Effect.fn("items.listItems")(function* () {
  const ids = yield* listItemIds();

  return yield* Effect.forEach(ids, getItem, { concurrency: 8 });
});
