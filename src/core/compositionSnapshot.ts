import { Effect, Option, Schema } from "effect";

import { Composition, FrameRange } from "./composition.ts";
import { directory, type FilmFolder } from "./compositionRevision.ts";
import { Workspace } from "./workspace.ts";

/** What an exported MP4 was made of, kept beside it so a later read can tell it is still that one. */
export const Snapshot = Schema.fromJsonString(
  Schema.Struct({
    film: Composition,
    revision: Schema.String,
    assets: Schema.Record(Schema.String, Schema.String),
    master: Schema.Struct({ size: Schema.Int, mtime: Schema.Finite }),
    changes: Schema.optionalKey(Schema.Array(FrameRange)),
    digest: Schema.String,
    plan: Schema.optionalKey(Schema.String),
    content: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
);

export type Snapshot = typeof Snapshot.Type;

export const encodeSnapshot = (value: Snapshot) =>
  Schema.encodeEffect(Snapshot)(value).pipe(Effect.orDie);

/** The last export of the item's composition. */
export const latest = (item: FilmFolder) => `${directory(item)}/latest.json`;

/** The composition as the first produce left it, kept for the changes a review shows. */
export const firstDraft = (item: FilmFolder) => `${directory(item)}/first.json`;

export const readSnapshot = Effect.fnUntraced(function* (file: string) {
  const ws = yield* Workspace;

  if (!(yield* ws.exists(file))) return Option.none<Snapshot>();

  yield* ws.regularFile(file);

  return yield* Effect.option(Effect.flatMap(ws.readText(file), Schema.decodeEffect(Snapshot)));
});
