import { Effect, Option, Schema } from "effect";

import { Conflict, InvalidRequest, NotFound } from "./errors.ts";
import { ITEM_FILE, checkItemId, itemDir } from "./itemRead.ts";
import { videoId } from "./sceneSchema.ts";
import { ItemDoc, type ItemPointer, MAX_ITEM_POINTERS, type PointerObservation } from "./schema.ts";
import { Workspace } from "./workspace.ts";

/** A request's attached videos as stored: one per id, in order, with each title at admission. */
export interface CheckedPointers {
  readonly pointers?: ReadonlyArray<ItemPointer>;
  readonly pointerObservations?: ReadonlyArray<PointerObservation>;
}

interface Pointing {
  readonly pointers?: ReadonlyArray<ItemPointer> | undefined;
}

export const hasItemPointers = (value: Pointing) => (value.pointers?.length ?? 0) > 0;

const NONE: CheckedPointers = {};

const SourceDoc = Schema.Struct({ title: ItemDoc.fields.title, created: ItemDoc.fields.created });

const invalid = (message: string) => new InvalidRequest({ message });

const missing = (id: string) => new NotFound({ message: `Attached video not found: ${id}` });

/** Only this many different ids are looked up, however many name the same videos. */
const MAX_SENT = 4 * MAX_ITEM_POINTERS;

const tooMany = () => invalid(`A request can attach up to ${MAX_ITEM_POINTERS} videos`);

interface Claim {
  readonly id: string;
  readonly created: Option.Option<string>;
}

/** Each id once, where it first appears, with the creation time claimed for it. */
const merged = Effect.fnUntraced(function* (claims: ReadonlyArray<Claim>) {
  const kept = new Map<string, Claim>();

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
const onDisk = Effect.fnUntraced(function* (id: string) {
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
          Effect.fail(
            there
              ? invalid(`Attached video ${id} can't be read; remove it from the request`)
              : missing(id),
          ),
        ),
      ),
    );
});

const pointerTo = (id: string, created: string | undefined): ItemPointer => ({
  kind: "item",
  item: created === undefined ? { id } : { id, created },
});

/**
 * Admit the videos a request on `ownerId` attaches: each once, in order, spelled as its folder is,
 * with its creation time and its title now. A claimed creation time the video doesn't have means
 * its folder holds another video since it was picked.
 */
export const checkItemPointers = Effect.fn("itemPointers.check")(function* (
  ownerId: string,
  pointers: ReadonlyArray<ItemPointer> | undefined,
) {
  const sent = (pointers ?? []).map(({ item }) => ({
    id: item.id,
    created: Option.fromUndefinedOr(item.created),
  }));

  const claims = yield* merged(sent);

  if (claims.length === 0) return NONE;

  if (claims.length > MAX_SENT) return yield* tooMany();

  for (const { id } of claims) yield* checkItemId(id);

  const owner = Option.getOrElse(yield* onDisk(ownerId), () => ownerId);

  const found = yield* Effect.forEach(claims, (claim) =>
    Effect.gen(function* () {
      const id = yield* onDisk(claim.id).pipe(
        Effect.flatMap(Effect.fromOption),
        Effect.mapError(() => missing(claim.id)),
      );

      yield* refuseOwn(owner, id, claim.id);

      return { id, created: claim.created };
    }),
  );

  const videos = yield* merged(found);

  if (videos.length > MAX_ITEM_POINTERS) return yield* tooMany();

  const admitted = yield* Effect.forEach(videos, (video) =>
    Effect.gen(function* () {
      const { id } = video;
      const { title, created } = yield* sourceOf(id);

      if (Option.isSome(video.created) && video.created.value !== created)
        return yield* new Conflict({
          message: `Attached video ${id} is now a different video in the same folder. Pick it again before sending.`,
        });

      return { pointer: pointerTo(id, created), observation: { id, title } };
    }),
  );

  const checked: CheckedPointers = {
    pointers: admitted.map(({ pointer }) => pointer),
    pointerObservations: admitted.map(({ observation }) => observation),
  };

  return checked;
});
