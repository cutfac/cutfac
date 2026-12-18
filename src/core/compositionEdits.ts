import { Effect, Option } from "effect";

import { type LiveComposition } from "./composition.ts";
import { commitRevision, trackDraft, type RevisionEdit } from "./compositionHistory.ts";
import {
  matchesRevision,
  openRevision,
  rememberRevision,
  revisionFile,
  sourceFile,
} from "./compositionRevision.ts";
import {
  assertOutput,
  liveComposition,
  placeRevision,
  restoreComposition,
  withFilmLock,
} from "./compositionStore.ts";
import { Conflict } from "./errors.ts";
import type { Item } from "./items.ts";
import type { Feedback, EditContext } from "./schema.ts";
import { Workspace } from "./workspace.ts";

export const saveSelection = Effect.fn("composition.saveSelection")(function* (
  item: Item,
  live: LiveComposition,
) {
  const ws = yield* Workspace;
  const before = yield* rememberRevision(item, live);
  const output = yield* assertOutput(item, live.film);
  yield* trackDraft(item, live);

  const master = Option.isSome(output)
    ? `history/compositions/${output.value.digest}.mp4`
    : undefined;

  if (master !== undefined && !(yield* ws.exists(`${item.dir}/${master}`)))
    yield* ws.importFile(
      yield* ws.regularFile(`${item.dir}/${live.film.output}`),
      `${item.dir}/${master}`,
    );
  const context: EditContext = { before, beforeRevision: live.revision, master };

  return context;
});

export const returnToSelection = Effect.fnUntraced(function* (
  item: Item,
  f: Feedback,
  revision?: string,
) {
  yield* withFilmLock(
    item,
    Effect.gen(function* () {
      const live = yield* liveComposition(item);

      if (Option.isNone(live) || live.value.revision === revision) return;

      if (f.variants?.saved.some((v) => v.revision === live.value.revision) !== true)
        return yield* new Conflict({
          message: "A different edit is open. Save it as a version before comparing.",
        });
      const ws = yield* Workspace;
      const output = `${item.dir}/${live.value.film.output}`;
      const old = f.context?.master;
      const current = yield* assertOutput(item, live.value.film);

      if (Option.isSome(current) && old !== `history/compositions/${current.value.digest}.mp4`) {
        if (!live.value.published)
          return yield* new Conflict({ message: "The output changed while comparing versions." });

        if (old === undefined) yield* ws.remove(output);
        else {
          const file = `${item.dir}/${old}`;

          if (old !== `history/compositions/${yield* ws.digest(file)}.mp4`)
            return yield* new Conflict({ message: "The previous video changed." });
          yield* ws.importFile(yield* ws.regularFile(file), output);
          yield* restoreComposition(item, live.value.film.output);
        }
      }

      if (revision === undefined) yield* ws.remove(sourceFile(item));
      else yield* placeRevision(item, revision);
    }),
  );
});

export const chooseRevision = Effect.fn("composition.chooseRevision")(function* (
  item: Item,
  revision: string,
  edit: RevisionEdit,
  expected?: string,
) {
  return yield* withFilmLock(
    item,
    Effect.gen(function* () {
      const current = yield* liveComposition(item);
      const next = yield* openRevision(item, revision);

      if (
        Option.isNone(current) &&
        edit.variant !== undefined &&
        item.doc.feedback.some(
          (f) =>
            f.id === edit.feedbackId &&
            f.media === undefined &&
            f.variants?.media === next.film.output,
        )
      )
        yield* assertOutput(item, next.film);
      else if (!Option.exists(current, (c) => c.film.output === next.film.output))
        return yield* new Conflict({ message: "This version belongs to another video." });

      if (
        expected !== undefined &&
        Option.isSome(current) &&
        current.value.revision !== next.revision &&
        !(yield* matchesRevision(item, current.value, expected))
      )
        return yield* new Conflict({
          message: "There are newer edits. Review the video history before restoring this request.",
        });

      if (edit.master !== undefined) yield* placeRevision(item, revision, edit.master);
      yield* commitRevision(item, current, next, edit);

      return { after: revisionFile(next.revision), revision: next.revision };
    }),
  );
});
