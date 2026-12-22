import { Effect, Option, Result } from "effect";

import { applyClipCommand } from "./clipCommands.ts";
import {
  type Composition,
  type FrameRange,
  type LiveComposition,
  secondsAt,
  timeline,
  totalFrames,
} from "./composition.ts";
import { filmToken } from "./compositionEdits.ts";
import { describeFilm, openRevision, revisionFile } from "./compositionRevision.ts";
import { requestSelection } from "./compositionSelection.ts";
import { liveComposition, saveFilmInLock, withFilmLock } from "./compositionStore.ts";
import { showsBaseline, snapshotAfterInLock } from "./editSnapshots.ts";
import { markKept, versionChoices } from "./editVariants.ts";
import { Conflict, type CutfacError, InvalidRequest, StaleRevision } from "./errors.ts";
import { type IfMatch, checkMatch, ownerOf } from "./itemRevision.ts";
import { findFeedback, getItem } from "./items.ts";
import {
  type MergeBlock,
  type MergeItem,
  type MergePart,
  type MergeSide,
  mergeVariant,
} from "./variantMerge.ts";
import type { Workspace } from "./workspace.ts";

export interface VariantMergeOptions {
  readonly range?: FrameRange;
  readonly choices?: Readonly<Record<string, MergeSide>>;
  readonly split?: boolean;
}

export type VariantMergeBlock = MergeBlock | "file" | "base" | "range" | "media";

export type VariantMergePreview =
  | {
      readonly status: "ready";
      readonly revision: string;
      readonly base: string;
      readonly baseFrom: "variant" | "before" | "request";
      readonly range: FrameRange;
      readonly rangeFrom: "request" | "given";
      readonly items: readonly MergeItem[];
      readonly taken: number;
      readonly outside: number;
      readonly changes: readonly FrameRange[];
      readonly cuts: readonly number[];
      readonly film: LiveComposition;
    }
  | {
      readonly status: "unavailable";
      readonly reason: VariantMergeBlock;
      readonly message: string;
    };

const unavailable = (reason: VariantMergeBlock, message: string): VariantMergePreview => ({
  status: "unavailable",
  reason,
  message,
});

const FILE_VERSION = "This version was saved as a file, so only the whole version can be picked.";

const OTHER_VIDEO = "This version is of another video.";

const NO_BASE =
  "Cutfac can't tell what this version was made from, so only the whole version can be picked.";

const LOST_RANGE =
  "Cutfac can't find this request's range in the video now. Select the range to take.";

const SPLITTABLE: ReadonlySet<MergePart> = new Set(["footage", "voice", "look", "shot", "layer"]);

const splitCuts = (film: Composition, items: readonly MergeItem[], range: FrameRange): number[] => {
  const total = totalFrames(film);
  const boundaries = new Set(timeline(film).map((shot) => shot.until));
  const cuts = new Set<number>();

  for (const item of items) {
    if (item.kind !== "edge" || !SPLITTABLE.has(item.part) || item.mine === undefined) continue;

    for (const edge of [range.from, range.until]) {
      if (
        edge > 0 &&
        edge < total &&
        !boundaries.has(edge) &&
        item.mine.from < edge &&
        edge < item.mine.until
      )
        cuts.add(edge);
    }
  }

  return [...cuts].toSorted((a, b) => a - b);
};

const splitFilm = (film: Composition, cuts: readonly number[]) => {
  let next: Result.Result<Composition, string> = Result.succeed(film);

  for (const at of cuts) {
    if (Result.isFailure(next)) return next;
    next = applyClipCommand(next.success, { kind: "split", at });
  }

  return next;
};

export const previewVariantMerge = Effect.fn("variantApply.previewVariantMerge")(function* (
  id: string,
  feedbackId: string,
  variantId: string,
  options?: VariantMergeOptions,
) {
  const item = yield* getItem(id);
  const f = yield* findFeedback(item, feedbackId);
  const variants = f.variants;
  const chosen = variants?.saved.find((variant) => variant.id === variantId);

  if (chosen === undefined) {
    return yield* new InvalidRequest({
      message: `No version ${variantId} on ${feedbackId}. ${versionChoices(f)}`,
    });
  }

  const variantRevision = chosen.revision;

  if (variantRevision === undefined) return unavailable("file", FILE_VERSION);

  const baseline = f.context?.beforeRevision;

  const returnsToSelection = f.status === "open" && showsBaseline(f);

  const liveNow = Option.getOrUndefined(yield* liveComposition(item));
  let current: { readonly film: Composition; readonly revision: string } | undefined = liveNow;

  if (returnsToSelection && liveNow !== undefined && liveNow.revision !== baseline) {
    if (f.variants?.saved.some((v) => v.revision === liveNow.revision) !== true)
      return yield* new Conflict({
        message: "A different edit is open. Save it as a version (or undo it) before comparing.",
      });

    current = baseline === undefined ? undefined : yield* openRevision(item, baseline);
  }

  if (current === undefined || current.film.output !== variants?.media)
    return unavailable("media", OTHER_VIDEO);

  const candidates = [
    { from: "variant", revision: chosen.base },
    { from: "before", revision: baseline },
    { from: "request", revision: f.context?.revision },
  ] as const;

  let base:
    | {
        readonly revision: string;
        readonly film: Composition;
        readonly from: "variant" | "before" | "request";
      }
    | undefined;

  for (const candidate of candidates) {
    if (candidate.revision === undefined) continue;

    const opened = yield* openRevision(item, candidate.revision).pipe(
      Effect.map((doc) => ({ status: "opened" as const, doc })),
      Effect.catchTag("NotFound", () => Effect.succeed({ status: "missing" as const })),
      Effect.orElseSucceed(() => ({ status: "blocked" as const })),
    );

    if (opened.status === "opened") {
      base = { revision: candidate.revision, film: opened.doc.film, from: candidate.from };
      break;
    }

    if (opened.status === "blocked") return unavailable("base", NO_BASE);
  }

  if (base === undefined) return unavailable("base", NO_BASE);

  const variantDoc = yield* openRevision(item, variantRevision);
  const frames: number = totalFrames(current.film);

  let range: FrameRange;
  let rangeFrom: "request" | "given";

  if (options?.range !== undefined) {
    const given = options.range;

    if (
      !Number.isInteger(given.from) ||
      !Number.isInteger(given.until) ||
      given.from < 0 ||
      given.until <= given.from ||
      given.until > frames
    )
      return yield* new InvalidRequest({ message: "Select a range inside the film." });

    range = given;
    rangeFrom = "given";
  } else {
    const selection = requestSelection(f, current.film, current.revision);

    if (selection.status === "otherMedia") return unavailable("media", OTHER_VIDEO);

    if (selection.status === "unresolved") return unavailable("range", LOST_RANGE);

    range = selection.status === "resolved" ? selection.range : { from: 0, until: frames };
    rangeFrom = "request";
  }

  const input = {
    base: base.film,
    current: current.film,
    variant: variantDoc.film,
    range,
    ...(options?.choices !== undefined && { choices: options.choices }),
  };

  const plain = mergeVariant(input);

  if (Result.isFailure(plain)) return unavailable(plain.failure.reason, plain.failure.message);

  const candidateCuts = splitCuts(current.film, plain.success.items, range);
  let cuts = candidateCuts;
  let merge = plain.success;

  if (candidateCuts.length > 0) {
    const split = splitFilm(current.film, candidateCuts);

    if (Result.isFailure(split)) return unavailable("invalid", split.failure);

    const remerged = mergeVariant({ ...input, current: split.success });

    if (Result.isFailure(remerged))
      return unavailable(remerged.failure.reason, remerged.failure.message);

    cuts = candidateCuts.filter(
      (cut) =>
        !remerged.success.items.some(
          (entry) => entry.mine !== undefined && entry.mine.from < cut && cut < entry.mine.until,
        ),
    );

    if (cuts.length === candidateCuts.length) {
      if (options?.split === true) merge = remerged.success;
    } else if (cuts.length > 0) {
      const keptSplit = splitFilm(current.film, cuts);

      if (Result.isFailure(keptSplit)) return unavailable("invalid", keptSplit.failure);

      const keptMerged = mergeVariant({ ...input, current: keptSplit.success });

      if (Result.isFailure(keptMerged))
        return unavailable(keptMerged.failure.reason, keptMerged.failure.message);

      if (options?.split === true) merge = keptMerged.success;
    }
  }

  const described = yield* describeFilm(item, merge.film);
  const film: LiveComposition = { ...described, changes: merge.changes, published: false };

  return {
    status: "ready" as const,
    revision: current.revision,
    base: base.revision,
    baseFrom: base.from,
    range,
    rangeFrom,
    items: merge.items,
    taken: merge.taken,
    outside: merge.outside,
    changes: merge.changes,
    cuts,
    film,
  };
});

/**
 * Take part of a version into the film, as previewed at `options.revision`. Everything the merge
 * depends on is checked under the film lock before anything changes: the item and film `ifMatch`
 * names, the preview's revision, its choices and the version.
 */
export const applyVariantMerge = Effect.fn("variantApply.applyVariantMerge")(function* (
  id: string,
  feedbackId: string,
  variantId: string,
  options: VariantMergeOptions & { readonly revision: string },
  before?: Effect.Effect<void, CutfacError, Workspace>,
  ifMatch?: IfMatch,
) {
  return yield* withFilmLock(
    { id },
    Effect.gen(function* () {
      if (before !== undefined) yield* before;
      const read = yield* getItem(id);
      const owner = ownerOf(read);
      yield* checkMatch(ifMatch, "item", owner, read.revision);
      yield* checkMatch(ifMatch, "film", owner, yield* filmToken(read));
      const f = yield* findFeedback(read, feedbackId);
      const preview = yield* previewVariantMerge(id, feedbackId, variantId, options);

      if (preview.status !== "ready")
        return yield* new InvalidRequest({ message: preview.message });

      if (preview.revision !== options.revision)
        return yield* new StaleRevision({
          message: "The video changed since the preview. Check the preview again.",
          part: "film",
          current: preview.revision,
        });

      const ids = new Set(preview.items.map((entry) => entry.id));
      const stale = Object.keys(options.choices ?? {}).find((key) => !ids.has(key));

      if (stale !== undefined)
        return yield* new InvalidRequest({
          message: `Check the preview again: ${stale} is no longer a choice.`,
        });

      const chosen = f.variants?.saved.find((variant) => variant.id === variantId);

      if (chosen === undefined)
        return yield* new InvalidRequest({
          message: `No version ${variantId} on ${feedbackId}. ${versionChoices(f)}`,
        });

      // The preview already counts the film as back on the request's selection.
      const item = yield* snapshotAfterInLock(id, feedbackId);

      if (preview.taken === 0) return { item, revision: undefined, taken: 0 };

      const part = {
        start: secondsAt(preview.film.film.fps, preview.range.from),
        end: secondsAt(preview.film.film.fps, preview.range.until),
      };

      const saved = yield* saveFilmInLock(
        item,
        preview.film.film,
        options.revision,
        { cause: "edit", feedbackId, variant: chosen.label, part },
        before,
      ).pipe(
        Effect.catchTag("StaleRevision", () =>
          Effect.fail(new Conflict({ message: "The video changed while taking this part." })),
        ),
      );

      const kept = yield* markKept(
        item,
        feedbackId,
        chosen.label,
        revisionFile(saved),
        saved,
        saved,
        part,
      );

      return { item: kept, revision: saved, taken: preview.taken };
    }),
  );
});
