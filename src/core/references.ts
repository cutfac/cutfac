import { Effect, Option, Random } from "effect";

import {
  Conflict,
  InvalidRequest,
  NotFound,
  type StaleRevision,
  type WorkspaceError,
} from "./errors.ts";
import { withLock } from "./fileLock.ts";
import { fileKey } from "./fileName.ts";
import { getItem, type Item } from "./itemRead.ts";
import { checkOwner, type IfMatch, ownerOf } from "./itemRevision.ts";
import { extension, type MediaKind, mediaKind } from "./media.ts";
import { type ImportSource, Workspace, type WorkspaceService } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

/** The folder in an item for what the user hands the agent to work from: a logo, a script, photos. */
export const REFERENCES = "references";

/**
 * Where files the user hands an agent are kept: a folder inside what they belong to, such as an
 * item's `references/`. Paths to the files are relative to `owner`, such as `references/logo.png`.
 */
export interface ReferenceFolder {
  /** Workspace-relative: the item's folder, or whatever else the files belong to. */
  readonly owner: string;
  /** The folder inside `owner` that holds the files. */
  readonly name: string;
}

/** An item's references folder. */
export const itemReferences = (item: Item): ReferenceFolder => ({
  owner: item.dir,
  name: REFERENCES,
});

const LEASE = { timeoutMs: 10_000, baseDelayMs: 5, maxDelayMs: 100 };

const busy = () =>
  new Conflict({ message: "Another process kept these files busy for 10 s. Try again." });

const lost = () =>
  new Conflict({
    message: "Another process took over these references. Check the files before continuing.",
  });

/**
 * Hold a references folder across processes, so two drops at once never take the same name and
 * a removal never races an addition. Named by the owner's spelling on disk; taken alone, never
 * while holding another lock.
 */
const withReferences = <A, E, R>(
  folder: ReferenceFolder,
  work: (held: Effect.Effect<void, Conflict | WorkspaceError>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const ws = yield* Workspace;

    const owner = Option.getOrElse(
      yield* ws.onDisk(folder.owner).pipe(Effect.orElseSucceed(() => Option.none<string>())),
      () => folder.owner,
    );

    const lease = `${STATE_DIR}/references/${fileKey(`${owner}/${folder.name}`)}.lock`;

    return yield* ws.exclusive(
      lease,
      withLock(
        lease,
        ({ check }) => work(check.pipe(Effect.catchTag("LockLost", () => Effect.fail(lost())))),
        LEASE,
      ).pipe(Effect.catchTag("LockBusy", () => Effect.fail(busy()))),
    );
  });

export interface Reference {
  /** Relative to the folder's owner, such as `references/logo.png` in an item. */
  readonly path: string;
  readonly name: string;
  readonly dir: boolean;
  /** For a folder: how many files are in it, counted all the way down. */
  readonly files?: number | undefined;
  /** Bytes; for a folder, of everything in it. */
  readonly size: number;
  readonly mtime: number;
  /** Set for a picture or video, which the board shows as a thumbnail. */
  readonly kind?: MediaKind | undefined;
}

export interface ReferenceUpload {
  /** A temporary upload path or the contents of an already opened file. */
  readonly source: ImportSource;
  /** Its path in what the user dropped: `logo.png`, or `photos/2024/a.jpg` inside a folder. */
  readonly path: string;
}

const segmentsOf = (path: string) =>
  Option.liftPredicate(
    path.split(/[/\\]/).filter((segment) => segment !== "" && segment !== "."),
    (segments) => !segments.includes(".."),
  );

/** Files and bytes in a folder, all the way down. */
const tally = (
  ws: WorkspaceService,
  rel: string,
): Effect.Effect<{ files: number; size: number }, WorkspaceError> =>
  Effect.gen(function* () {
    const counts = yield* Effect.forEach(
      yield* ws.list(rel),
      (entry) =>
        entry.dir
          ? tally(ws, `${rel}/${entry.name}`)
          : Effect.succeed({ files: 1, size: entry.size }),
      { concurrency: 4 },
    );

    return counts.reduce(
      (total, count) => ({ files: total.files + count.files, size: total.size + count.size }),
      { files: 0, size: 0 },
    );
  });

/** What is in a references folder, top level only; a folder is one entry. */
export const listReferences = Effect.fn("references.listReferences")(function* (
  folder: ReferenceFolder,
) {
  const ws = yield* Workspace;
  const root = `${folder.owner}/${folder.name}`;

  return yield* Effect.forEach(
    yield* ws.list(root),
    (entry) =>
      Effect.gen(function* () {
        const reference: Reference = {
          path: `${folder.name}/${entry.name}`,
          name: entry.name,
          dir: entry.dir,
          size: entry.size,
          mtime: entry.mtime,
          kind: entry.dir ? undefined : Option.getOrUndefined(mediaKind(entry.name)),
        };

        if (!entry.dir) return reference;

        const inner = yield* tally(ws, `${root}/${entry.name}`);

        return { ...reference, files: inner.files, size: inner.size };
      }),
    { concurrency: 4 },
  );
});

const nameKey = (name: string) => name.normalize("NFC").toLowerCase();

function freeName(name: string, dir: boolean, taken: ReadonlySet<string>): string {
  const ext = dir ? "" : extension(name);
  const stem = ext === "" ? name : name.slice(0, name.length - ext.length - 1);
  const suffix = name.slice(stem.length);
  let free = name;

  for (let n = 2; taken.has(nameKey(free)); n++) free = `${stem}-${n}${suffix}`;

  return free;
}

function nestedPaths() {
  const directories = new Map<string, string>();
  const siblings = new Map<string, Set<string>>();

  return (path: string) => {
    const parts = path.split("/");

    return parts.reduce((parent, part, i) => {
      const dir = i < parts.length - 1;
      const key = `${parent}${nameKey(part)}`;
      const existing = directories.get(key);

      if (dir && existing !== undefined) return existing;

      const taken = siblings.get(parent) ?? new Set<string>();
      siblings.set(parent, taken);
      const name = freeName(part, dir, taken);
      taken.add(nameKey(name));
      const allocated = `${parent}${name}${dir ? "/" : ""}`;

      if (dir) directories.set(key, allocated);

      return allocated;
    }, "");
  };
}

/** What the caller requires to still hold, such as the owner of the item taking the files. */
export type ReferenceCheck = Effect.Effect<
  void,
  StaleRevision | NotFound | InvalidRequest | WorkspaceError | Conflict,
  Workspace
>;

const publishReference = Effect.fnUntraced(function* (
  root: string,
  source: ImportSource,
  to: string,
  held: Effect.Effect<void, Conflict | WorkspaceError>,
  check?: ReferenceCheck,
) {
  const ws = yield* Workspace;
  // Staged in the folder that holds the references, not beside the file: the folders of a nested
  // drop are made only once the copy is through and the video taking it is still the one asked.
  const staged = `${root}/.staged-${yield* Random.nextInt}`;
  const parent = to.slice(0, to.lastIndexOf("/"));

  const reserve = Effect.gen(function* () {
    yield* held;
    yield* ws.safeDirectory(root);

    if (!(yield* ws.claimFile(staged)))
      return yield* new Conflict({
        message: "Could not reserve a temporary file for this reference.",
      });
  });

  yield* Effect.acquireUseRelease(
    reserve,
    () =>
      ws
        .importFile(source, staged)
        .pipe(
          Effect.andThen(held),
          Effect.andThen(check ?? Effect.void),
          Effect.andThen(parent === root ? Effect.void : ws.safeDirectory(parent)),
          Effect.andThen(ws.publish(staged, to)),
        ),
    () => Effect.ignore(ws.remove(staged)),
  );
});

/**
 * Copy what the user dropped, pasted or picked into a references folder. A folder keeps its
 * structure; a name already taken gets a `-2`, `-3`… suffix. Dotfiles such as `.DS_Store` are
 * left out. Returns the paths of what was added, relative to the folder's owner, one per file or
 * folder.
 */
export const addReferences = Effect.fn("references.addReferences")(function* (
  folder: ReferenceFolder,
  uploads: ReadonlyArray<ReferenceUpload>,
  check?: ReferenceCheck,
) {
  const ws = yield* Workspace;
  const root = `${folder.owner}/${folder.name}`;

  /** Each dropped file is its own entry; files of one dropped folder go together. */
  const entries: Array<{ name: string; dir: boolean; files: ReferenceUpload[] }> = [];
  const folders = new Map<string, ReferenceUpload[]>();

  for (const upload of uploads) {
    const segments = segmentsOf(upload.path);

    if (Option.isNone(segments)) {
      return yield* new InvalidRequest({ message: `Not a path inside the drop: ${upload.path}` });
    }

    const [top, ...rest] = segments.value;

    if (top === undefined || segments.value.some((segment) => segment.startsWith("."))) continue;

    if (rest.length === 0) {
      entries.push({ name: top, dir: false, files: [{ ...upload, path: "" }] });
      continue;
    }

    const grouped = folders.get(nameKey(top));
    const file = { ...upload, path: rest.join("/") };

    if (grouped === undefined) {
      const files = [file];
      folders.set(nameKey(top), files);
      entries.push({ name: top, dir: true, files });
    } else {
      grouped.push(file);
    }
  }

  if (check !== undefined) yield* check;

  return yield* withReferences(folder, (held) =>
    Effect.gen(function* () {
      const taken = new Set((yield* ws.list(root)).map((entry) => nameKey(entry.name)));
      const added: string[] = [];

      for (const entry of entries) {
        const name = freeName(entry.name, entry.dir, taken);
        taken.add(nameKey(name));
        const nested = nestedPaths();

        for (const file of entry.files) {
          const to = file.path === "" ? `${root}/${name}` : `${root}/${name}/${nested(file.path)}`;
          yield* publishReference(root, file.source, to, held, check);
        }

        added.push(`${folder.name}/${name}`);
      }

      return added;
    }),
  );
});

export const itemOwnerCheck = (id: string, ifMatch: IfMatch | undefined): ReferenceCheck =>
  ifMatch === undefined
    ? Effect.void
    : Effect.flatMap(getItem(id), (item) => checkOwner(ifMatch, ownerOf(item)));

export const addItemReferences = Effect.fn("references.addItemReferences")(function* (
  id: string,
  uploads: ReadonlyArray<ReferenceUpload>,
  ifMatch?: IfMatch,
  before?: ReferenceCheck,
) {
  const item = yield* getItem(id);
  yield* checkOwner(ifMatch, ownerOf(item));
  const check = Effect.andThen(itemOwnerCheck(id, ifMatch), before ?? Effect.void);
  const added = yield* addReferences(itemReferences(item), uploads, check);

  return { item: yield* getItem(id), added };
});

const topLevelName = (path: string) =>
  Option.flatMap(segmentsOf(path), ([folder, name, ...rest]) =>
    folder === REFERENCES && rest.length === 0 ? Option.fromUndefinedOr(name) : Option.none(),
  );

/** What the board shows of a reference, to tell it from another put under the same name. */
export interface ReferenceStamp {
  readonly size: number;
  readonly mtime: number;
}

/**
 * Delete one file or folder from an item's references, if it is still the one the user saw,
 * `expect`, as `listReferences` showed it. One already gone is left so; one put in its place under
 * the same name stays, and the removal fails with Conflict.
 */
export const removeReference = Effect.fn("references.removeReference")(function* (
  item: Item,
  path: string,
  expect: ReferenceStamp,
  ifMatch?: IfMatch,
) {
  const name = topLevelName(path);

  if (Option.isNone(name)) {
    return yield* new InvalidRequest({ message: `Not a reference of the item: ${path}` });
  }

  const folder = itemReferences(item);

  yield* withReferences(folder, (held) =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const shown = yield* listReferences(folder);
      const currentItem = yield* getItem(item.id);
      yield* checkOwner(ifMatch, ownerOf(currentItem));
      const current = shown.find((entry) => entry.name === name.value);

      if (current === undefined) return;

      if (current.size !== expect.size || current.mtime !== expect.mtime)
        return yield* new Conflict({
          message: `${path} was replaced since it was listed, so it stays. Look at it again.`,
        });

      yield* held;
      yield* ws.remove(`${folder.owner}/${REFERENCES}/${name.value}`);
    }),
  );
});

/**
 * Check the files a request names as attachments: each must be in the item's references folder.
 * Returns them cleaned up (`references/./a.png` → `references/a.png`), or undefined for none.
 */
export const checkAttachments = Effect.fn("references.checkAttachments")(function* (
  dir: string,
  paths: ReadonlyArray<string> | undefined,
) {
  if (paths === undefined || paths.length === 0) return undefined;

  const ws = yield* Workspace;
  const checked: string[] = [];

  for (const path of paths) {
    const segments = Option.filter(
      segmentsOf(path),
      (inside) => inside.length >= 2 && inside[0] === REFERENCES,
    );

    if (Option.isNone(segments)) {
      return yield* new InvalidRequest({ message: `Attachments live in references/: ${path}` });
    }

    const clean = segments.value.join("/");

    if (!(yield* ws.exists(`${dir}/${clean}`))) {
      return yield* new NotFound({ message: `Attached file not found: ${path}` });
    }

    checked.push(clean);
  }

  return checked;
});
