import { Effect, Option, Predicate, Schema, Struct } from "effect";

import { Conflict, InvalidRequest, NotFound } from "./errors.ts";
import { ITEM_FILE, checkItemId, getItem, itemDir } from "./itemRead.ts";
import { admitPart } from "./pointerParts.ts";
import { videoId } from "./sceneSchema.ts";
import {
  ItemDoc,
  type ItemPointer,
  MAX_ITEM_POINTERS,
  type PointerObservation,
  type PointerPart,
} from "./schema.ts";
import { Workspace } from "./workspace.ts";

/** An admitted part's excerpt and staged frame token, kept for the request's folder. */
export interface StagedPointer {
  readonly index: number;
  readonly key: string;
  readonly excerpt: string;
  readonly frame: Option.Option<string>;
}

/** A request's attachments as stored: each once, in order, with what admission observed. */
export interface CheckedPointers {
  readonly pointers?: ReadonlyArray<ItemPointer>;
  readonly pointerObservations?: ReadonlyArray<PointerObservation>;
  readonly staged?: ReadonlyArray<StagedPointer>;
}

interface Pointing {
  readonly pointers?: ReadonlyArray<ItemPointer> | undefined;
}

export const hasItemPointers = (value: Pointing) => (value.pointers?.length ?? 0) > 0;

const NONE: CheckedPointers = {};

const SourceDoc = Schema.Struct({ title: ItemDoc.fields.title, created: ItemDoc.fields.created });

const invalid = (message: string) => new InvalidRequest({ message });

const missing = (id: string) => new NotFound({ message: `Attached video not found: ${id}` });

const unreadable = (id: string) =>
  invalid(`Attached video ${id} can't be read; remove it from the request`);

const replaced = (id: string) =>
  new Conflict({
    message: `Attached video ${id} is now a different video in the same folder. Pick it again before sending.`,
  });

/** Only this many different ids are looked up, however many name the same videos. */
const MAX_SENT = 4 * MAX_ITEM_POINTERS;

const tooMany = () => invalid(`A request can attach up to ${MAX_ITEM_POINTERS} videos`);

interface Claim {
  readonly id: string;
  readonly created: Option.Option<string>;
}

/** Each id once, where it first appears, with the creation time claimed for it. */
const merged = Effect.fnUntraced(function* <C extends Claim>(claims: ReadonlyArray<C>) {
  const kept = new Map<string, C>();

  for (const claim of claims) {
    const prior = kept.get(claim.id);

    if (prior === undefined) {
      kept.set(claim.id, claim);
      continue;
    }

    if (
      Option.isSome(prior.created) &&
      Option.isSome(claim.created) &&
      prior.created.value !== claim.created.value
    )
      return yield* invalid(`Attached video ${claim.id} was sent twice as two different videos`);

    kept.set(claim.id, { ...prior, created: Option.orElse(prior.created, () => claim.created) });
  }

  return [...kept.values()];
});

const refuseOwn = (owner: string, id: string, sent: string) => {
  if (id === owner)
    return Effect.fail(invalid(`A request can't attach the video it is about: ${sent}`));

  if (id === videoId(owner))
    return Effect.fail(
      invalid(`A scene's request can't attach the video the scene is from: ${sent}`),
    );

  return Effect.void;
};

/** The id as the item's folders are named on disk, when its item.yaml is reached through no link. */
export const itemOnDisk = Effect.fnUntraced(function* (id: string) {
  const ws = yield* Workspace;

  const file = yield* ws
    .onDisk(`${itemDir(ws, id)}/${ITEM_FILE}`)
    .pipe(Effect.orElseSucceed(() => Option.none<string>()));

  return Option.map(file, (named) =>
    named
      .split("/")
      .slice(-1 - id.split("/").length, -1)
      .join("/"),
  );
});

/** Its title and creation time; one that can't be read is refused without repeating its text. */
const sourceOf = Effect.fnUntraced(function* (id: string) {
  const ws = yield* Workspace;
  const file = `${itemDir(ws, id)}/${ITEM_FILE}`;

  yield* ws.regularFile(file).pipe(Effect.mapError(() => missing(id)));

  return yield* ws
    .readYaml(file, SourceDoc)
    .pipe(
      Effect.catchTag("WorkspaceError", () =>
        Effect.flatMap(ws.exists(file).pipe(Effect.orElseSucceed(() => false)), (there) =>
          Effect.fail(there ? unreadable(id) : missing(id)),
        ),
      ),
    );
});

const partSource = (id: string) =>
  getItem(id).pipe(
    Effect.mapError((error) =>
      Predicate.isTagged(error, "NotFound") ? missing(id) : unreadable(id),
    ),
  );

const pointerTo = (id: string, created: string | undefined): ItemPointer => ({
  kind: "item",
  item: created === undefined ? { id } : { id, created },
});

interface Attachment {
  readonly id: string;
  readonly part: PointerPart | undefined;
}

/** Every part where it was sent, and each whole video once, where it first appears. */
const attachmentsOf = (pointers: ReadonlyArray<ItemPointer>, spelled: Map<string, string>) => {
  const wholes = new Set<string>();

  return pointers.flatMap(({ item, part }): Attachment[] => {
    const id = spelled.get(item.id) ?? item.id;

    if (part !== undefined) return [{ id, part }];

    if (wholes.has(id)) return [];
    wholes.add(id);

    return [{ id, part }];
  });
};

/**
 * Each attachment once by its identity, a part's key or a whole video's folder, as the board tells
 * them apart. Part keys also name folders, so two that differ only in case are one on most disks.
 */
const refuseSharedKeys = (attached: ReadonlyArray<Attachment>) => {
  const keys = new Set<string>();
  const folders = new Map<string, string>();

  for (const { id, part } of attached) {
    const key = part?.key ?? id;

    if (keys.has(key)) return Effect.fail(invalid(`Attachment ${key} was sent twice`));
    keys.add(key);

    if (part === undefined) continue;
    const other = folders.get(key.toLowerCase());

    if (other !== undefined)
      return Effect.fail(invalid(`Attached parts ${other} and ${key} differ only in case`));
    folders.set(key.toLowerCase(), key);
  }

  return Effect.void;
};

/**
 * Admit the videos and parts a request on `ownerId` attaches: whole videos each once, parts each
 * by key, in order, spelled as the folder is, with the creation time and title now. A claimed
 * creation time the video doesn't have means its folder holds another video since it was picked.
 * A part also opens the saved film it was taken from and keeps an excerpt of it to stage.
 */
export const checkItemPointers = Effect.fn("itemPointers.check")(function* (
  ownerId: string,
  pointers: ReadonlyArray<ItemPointer> | undefined,
) {
  const sent = pointers ?? [];

  const claims = yield* merged(
    sent.map(({ item }) => ({ id: item.id, created: Option.fromUndefinedOr(item.created) })),
  );

  if (claims.length === 0) return NONE;

  if (claims.length > MAX_SENT) return yield* tooMany();

  for (const { id } of claims) yield* checkItemId(id);

  const owner = Option.getOrElse(yield* itemOnDisk(ownerId), () => ownerId);

  const found = yield* Effect.forEach(claims, (claim) =>
    Effect.gen(function* () {
      const id = yield* itemOnDisk(claim.id).pipe(
        Effect.flatMap(Effect.fromOption),
        Effect.mapError(() => missing(claim.id)),
      );

      yield* refuseOwn(owner, id, claim.id);

      return { id, created: claim.created, named: claim.id };
    }),
  );

  const videos = yield* merged(found);
  const attached = attachmentsOf(sent, new Map(found.map(({ id, named }) => [named, id])));

  yield* refuseSharedKeys(attached);

  if (attached.length > MAX_ITEM_POINTERS) return yield* tooMany();

  const sources = yield* Effect.forEach(videos, (video) =>
    Effect.gen(function* () {
      const { id } = video;
      const { title, created } = yield* sourceOf(id);

      if (Option.isSome(video.created) && video.created.value !== created)
        return yield* replaced(id);

      return [id, { title, created }] as const;
    }),
  );

  const titled = new Map(sources);

  const admitted = yield* Effect.forEach(attached, ({ id, part }) =>
    Effect.gen(function* () {
      const seenFirst = titled.get(id);

      if (seenFirst === undefined) return yield* missing(id);
      const { title, created } = seenFirst;
      const pointer = pointerTo(id, created);

      if (part === undefined) return { pointer, observation: { id, title }, staged: Option.none() };

      const opened = yield* partSource(id);

      if (opened.doc.created !== created) return yield* replaced(id);
      const { excerpt, shot, ...seen } = yield* admitPart(opened, title, part);
      const stored = shot === undefined ? part : { ...part, shot };

      return {
        pointer: { ...pointer, part: Struct.omit(stored, ["frame"]) },
        observation: { id, title, ...seen },
        staged: Option.some({ key: part.key, excerpt, frame: Option.fromUndefinedOr(part.frame) }),
      };
    }),
  );

  const checked: CheckedPointers = {
    pointers: admitted.map(({ pointer }) => pointer),
    pointerObservations: admitted.map(({ observation }) => observation),
    staged: admitted.flatMap(({ staged }, index) =>
      Option.match(staged, { onNone: () => [], onSome: (entry) => [{ index, ...entry }] }),
    ),
  };

  return checked;
});
