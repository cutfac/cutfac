import { Effect } from "effect";

import { chooseRevisionInLock, filmToken } from "./compositionEdits.ts";
import { clearReview } from "./compositionReview.ts";
import { restoreComposition, withFilmLock } from "./compositionStore.ts";
import { restoreCode, restoreCodeFrom } from "./editCode.ts";
import { keptFile, itemRel, variantCodeDir } from "./editFiles.ts";
import { showsBaseline, snapshotAfterInLock } from "./editSnapshots.ts";
import { hasVersions, markKept, pendingVariants, versionChoices } from "./editVariants.ts";
import { Conflict, InvalidRequest, type NotFound, type WorkspaceError } from "./errors.ts";
import { recordMedia } from "./historyMedia.ts";
import { type IfMatch, checkMatch, ownerOf } from "./itemRevision.ts";
import {
  type Item,
  findFeedback,
  getItem,
  mutateItem,
  updateFeedback,
  withDecision,
} from "./items.ts";
import type { Feedback } from "./schema.ts";
import { nowIso } from "./time.ts";
import { Workspace } from "./workspace.ts";

/** The take the user saw when they chose it: its file, and the film revision it holds if any. */
export interface SeenTake {
  readonly file: string;
  readonly revision?: string | undefined;
}

interface Checked {
  readonly item: Item;
  readonly entry: Feedback;
  /** The live film's token when the decision started. */
  readonly film: string;
}

type Before = Effect.Effect<void, WorkspaceError | Conflict | NotFound | InvalidRequest, Workspace>;

/**
 * Run the user's decision on a request under the film lock, once the item and film are still the
 * ones `ifMatch` names: a StaleRevision leaves everything as it was. `work` checks the request's
 * state before its first change.
 */
const decide = <A, E, R>(
  id: string,
  feedbackId: string,
  ifMatch: IfMatch | undefined,
  work: (checked: Checked) => Effect.Effect<A, E, R>,
  before?: Before,
) =>
  withFilmLock(
    { id },
    Effect.gen(function* () {
      if (before !== undefined) yield* before;
      const item = yield* getItem(id);
      const owner = ownerOf(item);
      yield* checkMatch(ifMatch, "item", owner, item.revision);
      const film = yield* filmToken(item);
      yield* checkMatch(ifMatch, "film", owner, film);

      return yield* work({ item, entry: yield* findFeedback(item, feedbackId), film });
    }),
  );

/** The user keeps the result. */
export const approveEdit = Effect.fn("edits.approveEdit")(function* (
  id: string,
  feedbackId: string,
  ifMatch?: IfMatch,
) {
  return yield* decide(id, feedbackId, ifMatch, ({ entry }) =>
    Effect.gen(function* () {
      if (pendingVariants(entry))
        return yield* new InvalidRequest({ message: "Pick one of the versions, or keep none" });

      yield* snapshotAfterInLock(id, feedbackId);
      const now = yield* nowIso;

      return yield* mutateItem(id, (doc) =>
        updateFeedback(doc, id, feedbackId, (current) => withDecision(current, "approved", now)),
      );
    }),
  );
});

/**
 * The user rolls the media, and the agent's code with it, back to how they were when the request was
 * made. A request's versions stay to switch to, until the item is done.
 */
export const restoreBefore = Effect.fn("edits.restoreBefore")(function* (
  id: string,
  feedbackId: string,
  ifMatch?: IfMatch,
  before?: Before,
) {
  const restore = ({ entry }: Checked) =>
    Effect.gen(function* () {
      // Versions not picked from, or a pick undone, already left the media as it was.
      const asItWas = hasVersions(entry) && entry.decision !== "approved";
      const byRevision = entry.context?.beforeRevision !== undefined;
      const noBefore = new InvalidRequest({ message: "This request has no saved before version" });

      if (
        !byRevision &&
        !asItWas &&
        (entry.media === undefined || entry.context?.before === undefined)
      )
        return yield* noBefore;

      const item = yield* snapshotAfterInLock(id, feedbackId);
      const f = yield* findFeedback(item, feedbackId);
      const { media } = f;
      const beforeFile = f.context?.before;

      if (f.context?.beforeRevision !== undefined) {
        if (!asItWas)
          yield* chooseRevisionInLock(
            item,
            f.context.beforeRevision,
            { cause: "restore", feedbackId },
            f.context.afterRevision ?? f.context.beforeRevision,
          );
      } else if (!asItWas) {
        if (media === undefined || beforeFile === undefined) return yield* noBefore;

        const ws = yield* Workspace;
        yield* ws.copy(`${item.dir}/${beforeFile}`, `${item.dir}/${media}`);
        yield* restoreComposition(item, media);
        yield* recordMedia(item, [{ media, file: beforeFile }], { cause: "restore", feedbackId });
      }

      if (f.context?.beforeRevision === undefined) yield* restoreCode(item, feedbackId);
      const now = yield* nowIso;

      const restored = mutateItem(id, (doc) =>
        updateFeedback(doc, id, feedbackId, (current) => {
          if (current.variants === undefined) return withDecision(current, "restored", now);
          const { combined: _, part: _part, ...variants } = current.variants;

          return withDecision({ ...current, variants }, "restored", now);
        }),
      );

      return yield* f.context?.beforeRevision !== undefined && asItWas
        ? clearReview(item, restored)
        : restored;
    });

  return yield* decide(id, feedbackId, ifMatch, restore, before);
});

/** The take `variantId` of a request, which must still be the one the user saw. */
const chosenTake = (f: Feedback, variantId: string, take: SeenTake | undefined) => {
  if (!hasVersions(f))
    return Effect.fail(
      new InvalidRequest({ message: `No versions to pick from on ${f.id}. ${versionChoices(f)}` }),
    );

  const chosen = f.variants.saved.find((v) => v.id === variantId);

  if (chosen === undefined)
    return Effect.fail(
      new InvalidRequest({ message: `No version ${variantId} on ${f.id}. ${versionChoices(f)}` }),
    );

  if (take !== undefined && (chosen.file !== take.file || chosen.revision !== take.revision))
    return Effect.fail(
      new Conflict({
        message: "This version was replaced by a newer take. Compare the versions again.",
      }),
    );

  return Effect.succeed({ variants: f.variants, chosen });
};

/**
 * The user keeps one of the versions: it becomes the request's result. The others stay, so the
 * user can switch to one, until the item is done. With `take`, the version must still be the take
 * the user saw.
 */
export const pickVariant = Effect.fn("edits.pickVariant")(function* (
  id: string,
  feedbackId: string,
  variantId: string,
  ifMatch?: IfMatch,
  take?: SeenTake,
  before?: Before,
) {
  const pick = ({ item: read, entry, film }: Checked) =>
    Effect.gen(function* () {
      const { variants, chosen } = yield* chosenTake(entry, variantId, take);

      if (
        entry.decision === "approved" &&
        variants.picked === chosen.label &&
        variants.combined === undefined
      )
        return read;

      // An open request's film goes back to its selection first; the pick replaces that.
      const expected =
        showsBaseline(entry) && entry.status === "open" ? entry.context?.beforeRevision : film;

      const item = yield* snapshotAfterInLock(id, feedbackId);
      const { media } = variants;
      const ws = yield* Workspace;

      if (chosen.revision !== undefined) {
        let master: string | undefined;

        if (chosen.file.endsWith(".mp4")) {
          const dest = keptFile(item, feedbackId, chosen.id, media);
          yield* ws.copy(`${item.dir}/${chosen.file}`, dest);
          master = itemRel(item, dest);
        }

        const { after, revision } = yield* chooseRevisionInLock(
          item,
          chosen.revision,
          { cause: "edit", feedbackId, variant: chosen.label, master },
          expected,
        );

        return yield* markKept(item, feedbackId, chosen.label, after, revision);
      }

      const kept = keptFile(item, feedbackId, chosen.id, media);
      yield* ws.copy(`${item.dir}/${chosen.file}`, kept);
      yield* ws.copy(kept, `${item.dir}/${media}`);
      const file = itemRel(item, kept);
      yield* restoreCodeFrom(item, variantCodeDir(item, feedbackId, chosen.id));
      yield* restoreComposition(item, media);
      yield* recordMedia(item, [{ media, file, base: entry.context?.before }], {
        cause: "edit",
        feedbackId,
        variant: chosen.label,
      });

      return yield* markKept(item, feedbackId, chosen.label, file);
    });

  return yield* decide(id, feedbackId, ifMatch, pick, before);
});
