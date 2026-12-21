import { expect } from "bun:test";

import { Effect } from "effect";

import { filmToken } from "../src/core/compositionEdits.ts";
import {
  approveEdit,
  pickVariant,
  requestEdit,
  resolveEdit,
  restoreBefore,
} from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { Conflict, StaleRevision } from "../src/core/errors.ts";
import { ownerOf } from "../src/core/itemRevision.ts";
import { type Item, addFeedback, createItem, getItem } from "../src/core/items.ts";
import { applyVariantMerge, previewVariantMerge } from "../src/core/variantApply.ts";
import { testEffect } from "./effect.ts";
import { itemFiles } from "./itemFiles.ts";
import { tempWorkspace } from "./support.ts";
import { liveOf, saveLive, smallFilm } from "./variantMergeSupport.ts";

const it = testEffect(tempWorkspace("decisions"));

/** The revisions the board read the item at, sent with a decision. */
const seen = (id: string) =>
  Effect.gen(function* () {
    const item = yield* getItem(id);

    return { owner: ownerOf(item), item: item.revision, film: yield* filmToken(item) };
  });

const entryOf = (item: Item, feedbackId: string) =>
  item.doc.feedback.find((f) => f.id === feedbackId);

/** A film request with one saved take, resolved, so the board offers to pick it. */
const withTake = Effect.fnUntraced(function* (title: string) {
  const item = yield* createItem({ title });
  const base = smallFilm("base");
  yield* saveLive(item.id, base);

  const { feedback } = yield* requestEdit(item.id, {
    media: base.output,
    timecode: 1,
    end: 2,
    variants: 2,
    body: "Change the second title",
  });

  const take = yield* saveLive(item.id, smallFilm("take"));
  const { variant } = yield* saveVariant(item.id, feedback.id, "Take", base.output, take);
  yield* resolveEdit(item.id, feedback.id, "One take");

  return { id: item.id, feedbackId: feedback.id, variant };
});

/** A film request the agent changed the film for and hasn't resolved, so its result isn't saved. */
const edited = Effect.fnUntraced(function* (title: string) {
  const item = yield* createItem({ title });
  const base = smallFilm("base");
  yield* saveLive(item.id, base);

  const { feedback } = yield* requestEdit(item.id, {
    media: base.output,
    timecode: 1,
    end: 2,
    body: "Change the second title",
  });

  yield* saveLive(item.id, smallFilm("agent"));

  return { id: item.id, feedbackId: feedback.id };
});

// Regression: a pick read before another editor saved the film switched the film and history to
// the take, then failed on the item, and a retry changed them again.
it.live("a pick read before another save is refused and changes nothing", () =>
  Effect.gen(function* () {
    const { id, feedbackId, variant } = yield* withTake("Stale pick");
    const ifMatch = yield* seen(id);
    const other = yield* saveLive(id, smallFilm("someone else"));
    const before = yield* itemFiles(id);

    const error = yield* Effect.flip(pickVariant(id, feedbackId, variant.id, ifMatch));

    expect(error).toBeInstanceOf(StaleRevision);
    expect(error).toMatchObject({ part: "film", current: other });
    expect(yield* itemFiles(id)).toEqual(before);

    const picked = yield* pickVariant(id, feedbackId, variant.id, yield* seen(id));

    expect(entryOf(picked, feedbackId)?.variants?.picked).toBe("Take");
    expect((yield* liveOf(id)).revision).toBe(variant.revision ?? "");
  }),
);

// Regression: a take saved again under the same id replaced the one the user compared and picked.
it.live("picking a take that was replaced since the user saw it is a conflict", () =>
  Effect.gen(function* () {
    const { id, feedbackId, variant } = yield* withTake("Replaced take");
    const before = yield* itemFiles(id);
    const seenTake = { file: variant.file, revision: "an older take" };

    const error = yield* Effect.flip(
      pickVariant(id, feedbackId, variant.id, yield* seen(id), seenTake),
    );

    expect(error).toBeInstanceOf(Conflict);
    expect(yield* itemFiles(id)).toEqual(before);

    const shown = { file: variant.file, revision: variant.revision };
    const picked = yield* pickVariant(id, feedbackId, variant.id, yield* seen(id), shown);

    expect(entryOf(picked, feedbackId)?.decision).toBe("approved");
  }),
);

// Regression: Keep and Restore saved the request's result and history before finding the item or
// film changed, so a refused decision still changed them.
it.live("keeping or restoring from a stale read is refused before the result is saved", () =>
  Effect.gen(function* () {
    const { id, feedbackId } = yield* edited("Stale decision");
    const staleItem = yield* seen(id);
    yield* addFeedback(id, { body: "A note in between" });
    const before = yield* itemFiles(id);

    const kept = yield* Effect.flip(approveEdit(id, feedbackId, staleItem));

    expect(kept).toBeInstanceOf(StaleRevision);
    expect(kept).toMatchObject({ part: "item" });
    expect(yield* itemFiles(id)).toEqual(before);

    const staleFilm = yield* seen(id);
    yield* saveLive(id, smallFilm("someone else"));
    const later = yield* itemFiles(id);

    const restored = yield* Effect.flip(restoreBefore(id, feedbackId, staleFilm));

    expect(restored).toBeInstanceOf(StaleRevision);
    expect(restored).toMatchObject({ part: "film" });
    expect(yield* itemFiles(id)).toEqual(later);

    const approved = yield* approveEdit(id, feedbackId, yield* seen(id));

    expect(entryOf(approved, feedbackId)?.decision).toBe("approved");
  }),
);

// Regression: taking part of a take put the film back on the request's selection before finding
// the item changed since the board read it.
it.live("taking part of a take from a stale read is refused and changes nothing", () =>
  Effect.gen(function* () {
    const { id, feedbackId, variant } = yield* withTake("Stale part");
    const preview = yield* previewVariantMerge(id, feedbackId, variant.id);

    if (preview.status !== "ready") return yield* Effect.die(preview.message);
    const ifMatch = yield* seen(id);
    yield* addFeedback(id, { body: "A note in between" });
    const before = yield* itemFiles(id);
    const options = { revision: preview.revision };

    const error = yield* Effect.flip(
      applyVariantMerge(id, feedbackId, variant.id, options, undefined, ifMatch),
    );

    expect(error).toBeInstanceOf(StaleRevision);
    expect(error).toMatchObject({ part: "item" });
    expect(yield* itemFiles(id)).toEqual(before);

    const merged = yield* applyVariantMerge(
      id,
      feedbackId,
      variant.id,
      options,
      undefined,
      yield* seen(id),
    );

    expect(merged.taken).toBeGreaterThan(0);
  }),
);
