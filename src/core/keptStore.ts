import { Effect, Option, Predicate, Result, Schema } from "effect";

import { Conflict, InvalidRequest, NotFound, WorkspaceError } from "./errors.ts";
import { withItemLease } from "./itemLock.ts";
import { checkItemPointers } from "./itemPointers.ts";
import { type Item, getItem, itemDir, requireItemDir } from "./itemRead.ts";
import { type IfMatch, NO_REVISION, checkMatch, ownerOf } from "./itemRevision.ts";
import {
  KEPT_FILE,
  type KeptChange,
  type KeptEntry,
  type KeptEntryView,
  KeptPointers,
  MAX_KEPT_POINTERS,
} from "./keptPointers.ts";
import { spelledOnDisk } from "./pointerEvidence.ts";
import { videoId } from "./sceneSchema.ts";
import type { ItemPointer, PointerObservation } from "./schema.ts";
import { nowIso } from "./time.ts";
import { Workspace, type WorkspaceService } from "./workspace.ts";

const EMPTY: KeptPointers = { version: 1, kept: [] };

const KeptJson = Schema.fromJsonString(KeptPointers, { space: 2 });

const decode = Schema.decodeEffect(KeptJson);

const encode = Schema.encodeEffect(KeptJson);

const isScene = (id: string) => videoId(id) !== id;

const keptFile = (ws: WorkspaceService, id: string) => `${itemDir(ws, id)}/${KEPT_FILE}`;

const fileError = (file: string) => (error: Schema.SchemaError) =>
  new WorkspaceError({ message: `${file}: ${error.message}` });

const keptId = (entry: KeptEntry) => entry.pointer.item.id;

/**
 * Each kept video by its folder's spelling now, once, where it first appears. Two spellings of one
 * folder kept as two different videos can't both be right, so the list can't be read.
 */
const canonical = Effect.fnUntraced(function* (file: string, kept: ReadonlyArray<KeptEntry>) {
  const seen = new Map<string, KeptEntry>();

  for (const entry of kept) {
    const id = yield* spelledOnDisk(keptId(entry));
    const prior = seen.get(id);

    if (prior === undefined) {
      seen.set(id, {
        ...entry,
        pointer: { ...entry.pointer, item: { ...entry.pointer.item, id } },
      });
      continue;
    }

    if (prior.pointer.item.created !== entry.pointer.item.created)
      return yield* new WorkspaceError({
        message: `${file}: ${id} is kept twice as two different videos`,
      });
  }

  return [...seen.values()];
});

const keptBytes = Effect.fnUntraced(function* (owner: string) {
  const ws = yield* Workspace;
  const file = keptFile(ws, owner);

  if (isScene(owner) || !(yield* ws.exists(file))) return Option.none<Uint8Array>();

  return Option.some(yield* ws.peekBytes(yield* ws.regularFile(file), Number.MAX_SAFE_INTEGER));
});

/** The token of the list's raw bytes, whether or not they decode. */
const keptRevision = (bytes: Option.Option<Uint8Array>) =>
  Option.match(bytes, {
    onNone: () => NO_REVISION,
    onSome: (data) => new Bun.CryptoHasher("sha256").update(data).digest("hex"),
  });

const decodeKept = Effect.fnUntraced(function* (owner: string, bytes: Option.Option<Uint8Array>) {
  if (Option.isNone(bytes)) return EMPTY;
  const file = keptFile(yield* Workspace, owner);
  const text = new TextDecoder().decode(bytes.value);
  const stored = yield* decode(text).pipe(Effect.mapError(fileError(file)));

  return { ...stored, kept: yield* canonical(file, stored.kept) };
});

const readFile = Effect.fnUntraced(function* (owner: string) {
  return yield* decodeKept(owner, yield* keptBytes(owner));
});

/** The videos kept on an item; none on a scene or without the file, an error when it can't be read. */
export const readKept = Effect.fn("kept.read")(function* (id: string) {
  return yield* readFile(yield* spelledOnDisk(id));
});

/** For prompts and agents, a list that can't be read is no list. */
export const keptOrEmpty = (id: string) => readKept(id).pipe(Effect.orElseSucceed(() => EMPTY));

/** keptOrEmpty with the token of the bytes it read, for an agent to see what it was given. */
export const loadKept = Effect.fn("kept.load")(function* (id: string) {
  const read = yield* Effect.result(
    Effect.flatMap(spelledOnDisk(id), (owner) =>
      Effect.map(keptBytes(owner), (bytes) => ({ owner, bytes })),
    ),
  );

  if (Result.isFailure(read)) return { kept: EMPTY, revision: NO_REVISION };
  const { owner, bytes } = read.success;
  const kept = yield* decodeKept(owner, bytes).pipe(Effect.orElseSucceed(() => EMPTY));

  return { kept, revision: keptRevision(bytes) };
});

/** The kept videos as attachments to resolve, titled as they were kept. */
export const asAttached = (kept: ReadonlyArray<KeptEntry>) =>
  [
    kept.map((entry) => entry.pointer),
    kept.map((entry): PointerObservation => ({ id: keptId(entry), title: entry.title })),
  ] as const;

const unreadableList = () =>
  new Conflict({
    message: "The videos kept on this video can't be read. Make the list again first.",
  });

/** A whole video admitted as a request's attachment is: spelled as on disk, with its title now. */
const admitKept = Effect.fnUntraced(function* (owner: string, pointer: ItemPointer) {
  if (pointer.part !== undefined)
    return yield* new InvalidRequest({ message: "Only a whole video can be kept on a video" });

  const checked = yield* checkItemPointers(owner, [pointer]);
  const admitted = checked.pointers?.[0];
  const seen = checked.pointerObservations?.[0];

  if (admitted === undefined || seen === undefined)
    return yield* new NotFound({ message: `Attached video not found: ${pointer.item.id}` });

  return { pointer: admitted, title: seen.title };
});

type Admitted = Effect.Success<ReturnType<typeof admitKept>>;

/** A change with the videos it names spelled as their folders are, and a video to keep admitted. */
type Resolved =
  | { readonly reset: true }
  | { readonly remove: string }
  | { readonly add: Admitted }
  | { readonly relink: { readonly from: string; readonly to: Admitted } };

const resolved = Effect.fnUntraced(function* (owner: string, change: KeptChange) {
  if ("reset" in change) return change satisfies Resolved;

  if ("remove" in change) return { remove: yield* spelledOnDisk(change.remove) } satisfies Resolved;

  if ("add" in change) return { add: yield* admitKept(owner, change.add) } satisfies Resolved;

  const { from, to } = change.relink;

  return {
    relink: { from: yield* spelledOnDisk(from), to: yield* admitKept(owner, to) },
  } satisfies Resolved;
});

const tooMany = () =>
  new InvalidRequest({ message: `A video can keep up to ${MAX_KEPT_POINTERS} videos` });

const applied = Effect.fnUntraced(function* (
  current: KeptPointers,
  change: Resolved,
  added: string,
) {
  const { kept } = current;

  if ("reset" in change) return EMPTY;

  if ("remove" in change) {
    const rest = kept.filter((entry) => keptId(entry) !== change.remove);

    return rest.length === kept.length ? current : { ...current, kept: rest };
  }

  if ("add" in change) {
    const entry = { ...change.add, added };

    const existing = kept.find((other) => keptId(other) === keptId(entry));

    if (existing !== undefined) {
      if (existing.pointer.item.created !== entry.pointer.item.created)
        return yield* new Conflict({
          message: "This video is already kept as an older version. Relink or remove it first.",
        });

      return current;
    }

    if (kept.length >= MAX_KEPT_POINTERS) return yield* tooMany();

    return { ...current, kept: [...kept, entry] };
  }

  const { from } = change.relink;
  const entry = { ...change.relink.to, added };

  if (!kept.some((other) => keptId(other) === from)) return current;

  return {
    ...current,
    kept: kept.flatMap((other) => {
      if (keptId(other) === from) return [entry];

      return keptId(other) === keptId(entry) ? [] : [other];
    }),
  };
});

/**
 * Change the videos kept on a video, one writer at a time under the item's lease, as item.yaml is
 * changed. A video to add or relink to is admitted before the item is locked; the item is read
 * again under the lock, so one deleted or broken meanwhile is left alone. With `ifMatch`, the
 * list's bytes must still be the ones it names, even when they don't decode.
 */
export const changeKept = Effect.fn("kept.change")(function* (
  id: string,
  change: KeptChange,
  ifMatch?: IfMatch,
) {
  const ws = yield* Workspace;

  yield* requireItemDir(id);
  const owner = yield* spelledOnDisk(id);

  if (isScene(owner))
    return yield* new InvalidRequest({ message: "A scene has no videos kept on it" });

  const named = yield* resolved(owner, change);
  const file = keptFile(ws, owner);

  yield* withItemLease("item", { id: owner }, (lease) =>
    Effect.gen(function* () {
      const item = yield* getItem(owner);
      const reset = "reset" in named;

      const stored = !reset
        ? yield* keptBytes(owner)
        : ifMatch === undefined
          ? Option.none<Uint8Array>()
          : yield* keptBytes(owner).pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()));

      if (ifMatch !== undefined)
        yield* checkMatch(ifMatch, "kept", ownerOf(item), keptRevision(stored));

      const current = reset
        ? EMPTY
        : yield* decodeKept(owner, stored).pipe(Effect.mapError(unreadableList));

      const next = yield* applied(current, named, yield* nowIso);

      if (!reset && next === current) return;
      const text = yield* encode(next).pipe(Effect.mapError(fileError(file)));

      yield* Effect.uninterruptible(Effect.andThen(lease.check, ws.writeText(file, text)));
    }),
  );
});

const viewOf = (owner: string, entry: KeptEntry) =>
  checkItemPointers(owner, [entry.pointer]).pipe(
    Effect.match({
      onSuccess: (checked): KeptEntryView => ({
        ...entry,
        title: checked.pointerObservations?.[0]?.title ?? entry.title,
        state: "available",
      }),
      onFailure: (error): KeptEntryView => ({
        ...entry,
        state: Predicate.isTagged(error, "Conflict") ? "replaced" : "missing",
      }),
    }),
  );

const keptView = (owner: string, bytes: Option.Option<Uint8Array>) =>
  decodeKept(owner, bytes).pipe(
    Effect.flatMap(({ kept }) => Effect.forEach(kept, (entry) => viewOf(owner, entry))),
    Effect.match({
      onSuccess: (kept) => ({ kept }),
      onFailure: (error) => ({ kept: [], keptError: error.message }),
    }),
  );

/** What the board shows of the videos kept on an item, and the token of the bytes it read. */
export const keptRevisionDetail = Effect.fn("kept.revisionDetail")(function* (item: Item) {
  const owner = yield* spelledOnDisk(item.id);

  if (isScene(owner)) return { shown: {}, revision: NO_REVISION };
  const read = yield* Effect.result(keptBytes(owner));

  if (Result.isFailure(read))
    return { shown: { kept: [], keptError: read.failure.message }, revision: NO_REVISION };

  return {
    shown: yield* keptView(owner, read.success),
    revision: keptRevision(read.success),
  };
});

/** What the board shows of the videos kept on an item; nothing for a scene. */
export const keptDetail = Effect.fn("kept.detail")(function* (item: Item) {
  return (yield* keptRevisionDetail(item)).shown;
});

/** The kept videos' titles as a request finds them, for the request to keep. */
export const keptObservations = Effect.fn("kept.observations")(function* (id: string) {
  const owner = yield* spelledOnDisk(id);
  const { kept } = yield* keptOrEmpty(owner);

  return yield* Effect.forEach(kept, (entry) =>
    Effect.map(viewOf(owner, entry), (view): PointerObservation => ({
      id: keptId(entry),
      title: view.title,
    })),
  );
});
