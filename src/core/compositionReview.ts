import { Effect, Option, Schema } from "effect";

import { changedRanges, FrameRange, totalFrames } from "./composition.ts";
import {
  directory,
  openRevision,
  sourceFile,
  type FilmFolder,
  type Revision,
} from "./compositionRevision.ts";
import { Workspace } from "./workspace.ts";

const Review = Schema.fromJsonString(
  Schema.Struct({
    revision: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
    changes: Schema.Array(FrameRange),
  }),
);

const reviewFile = (item: FilmFolder) => `${directory(item)}/review.json`;

const difference = (before: Revision, next: Revision) => {
  const replaced = new Set(
    Object.keys(next.assets).filter(
      (src) => before.assets[src] !== undefined && before.assets[src] !== next.assets[src],
    ),
  );

  return changedRanges(before.film, next.film, replaced);
};

export const reviewChanges = Effect.fn("composition.reviewChanges")(
  function* (item: FilmFolder, current: Revision) {
    const ws = yield* Workspace;
    const file = reviewFile(item);

    if (!(yield* ws.exists(file))) return Option.none<readonly FrameRange[]>();

    const review = yield* ws.readText(file).pipe(Effect.flatMap(Schema.decodeEffect(Review)));

    if (review.revision === current.revision) {
      const frames = totalFrames(current.film);

      return Option.some(review.changes.filter((change) => change.until <= frames));
    }

    const prior = yield* openRevision(item, review.revision);

    return Option.some(difference(prior, current));
  },
  Effect.orElseSucceed(Option.none<readonly FrameRange[]>),
);

export const writeReviewedFilm = Effect.fn("composition.writeReviewedFilm")(function* (
  item: FilmFolder,
  before: Option.Option<Revision>,
  next: Revision,
  text: string,
  baseline?: string,
) {
  const ws = yield* Workspace;

  const start =
    baseline !== undefined && !Option.exists(before, (doc) => doc.revision === baseline)
      ? yield* openRevision(item, baseline).pipe(
          Effect.asSome,
          Effect.orElseSucceed(() => before),
        )
      : before;

  const changes = Option.isSome(start) ? difference(start.value, next) : [];

  const review = yield* Schema.encodeEffect(Review)({ revision: next.revision, changes }).pipe(
    Effect.orDie,
  );

  const file = reviewFile(item);
  const previous = yield* ws.readText(file).pipe(Effect.option);
  yield* ws.writeText(file, review);
  yield* ws
    .writeText(sourceFile(item), text)
    .pipe(
      Effect.onError(() =>
        Effect.ignore(
          Option.isSome(previous) ? ws.writeText(file, previous.value) : ws.remove(file),
        ),
      ),
    );
}, Effect.uninterruptible);
