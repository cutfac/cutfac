import { expect } from "bun:test";

import { Effect, Option } from "effect";

import { type Composition, defineScene, defineVideo } from "../src/core/composition.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { pickVariant, requestEdit, resolveEdit, restoreBefore } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { redo, undo } from "../src/core/history.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { applyVariantMerge, previewVariantMerge } from "../src/core/variantApply.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const smallFilm = (second: string, first = "first"): Composition =>
  defineVideo({
    version: 1,
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    output: "Master.mp4",
    scenes: [
      defineScene({
        id: "scene-01",
        frames: 30,
        background: "#111111",
        layers: [
          { id: "title", kind: "text", text: first, color: "#ffffff", x: 80, y: 45, size: 16 },
        ],
      }),
      defineScene({
        id: "scene-02",
        frames: 30,
        background: "#222222",
        layers: [
          { id: "title", kind: "text", text: second, color: "#ffffff", x: 80, y: 45, size: 16 },
        ],
      }),
    ],
  });

const saveLive = (id: string, film: Composition) =>
  Effect.gen(function* () {
    const item = yield* getItem(id);
    const before = yield* liveComposition(item);

    return yield* saveFilm(
      item,
      film,
      Option.getOrUndefined(Option.map(before, (doc) => doc.revision)),
    );
  });

const liveOf = (id: string) =>
  Effect.gen(function* () {
    const item = yield* getItem(id);

    return Option.getOrThrow(yield* liveComposition(item));
  });

const partialSetup = Effect.fnUntraced(function* (title: string) {
  const item = yield* createItem({ title });
  const { id } = item;
  const base = smallFilm("base");

  yield* saveFilm(item, base, undefined);

  const requested = yield* requestEdit(id, {
    media: base.output,
    timecode: 1,
    end: 2,
    variants: 2,
    body: "Change both scene titles",
  });

  const feedbackId = requested.feedback.id;
  const variantRevision = yield* saveLive(id, smallFilm("variant-second", "variant-first"));
  const { variant } = yield* saveVariant(id, feedbackId, "Variant", base.output, variantRevision);

  yield* resolveEdit(id, feedbackId, "One take");

  const preview = yield* previewVariantMerge(id, feedbackId, variant.id);

  expect(preview.status).toBe("ready");

  if (preview.status !== "ready") return yield* Effect.die("Variant merge preview is not ready");

  expect(preview.range).toEqual({ from: 30, until: 60 });
  expect(preview.taken).toBeGreaterThan(0);
  expect(preview.outside).toBeGreaterThan(0);

  yield* applyVariantMerge(id, feedbackId, variant.id, { revision: preview.revision });

  const merged = yield* liveOf(id);
  const applied = (yield* getItem(id)).doc.feedback.find((entry) => entry.id === feedbackId);

  expect(merged.film).not.toEqual(smallFilm("variant-second", "variant-first"));
  expect(applied?.decision).toBe("approved");
  expect(applied?.variants?.combined).toBe(merged.revision);
  expect(applied?.context?.afterRevision).toBe(merged.revision);

  return { id, feedbackId, variant, variantRevision, mergedRevision: merged.revision };
});

it.live("picking a take after undoing a partial pick switches to it", () =>
  Effect.gen(function* () {
    const { id, feedbackId, variant, variantRevision, mergedRevision } =
      yield* partialSetup("Undo part pick");

    yield* pickVariant(id, feedbackId, variant.id);
    expect((yield* liveOf(id)).revision).toBe(variantRevision);

    yield* undo(id);

    const undone = (yield* getItem(id)).doc.feedback.find((entry) => entry.id === feedbackId);

    expect((yield* liveOf(id)).revision).toBe(mergedRevision);
    expect(undone?.variants?.combined).toBe(mergedRevision);
    expect(undone?.context?.afterRevision).toBe(mergedRevision);

    yield* pickVariant(id, feedbackId, variant.id);

    const picked = (yield* getItem(id)).doc.feedback.find((entry) => entry.id === feedbackId);

    expect((yield* liveOf(id)).revision).toBe(variantRevision);
    expect(picked?.variants?.picked).toBe(variant.label);
    expect(picked?.variants?.combined).toBeUndefined();
  }),
);

it.live("redoing a partial apply restores combined and the after revision", () =>
  Effect.gen(function* () {
    const { id, feedbackId, mergedRevision } = yield* partialSetup("Redo part");

    yield* undo(id);
    yield* redo(id);

    const live = yield* liveOf(id);
    const f = (yield* getItem(id)).doc.feedback.find((entry) => entry.id === feedbackId);

    expect(live.revision).toBe(mergedRevision);
    expect(f?.decision).toBe("approved");
    expect(f?.context?.afterRevision).toBe(live.revision);
    expect(f?.variants?.combined).toBe(live.revision);
  }),
);

it.live("rolling a partial take back to before clears combined", () =>
  Effect.gen(function* () {
    const { id, feedbackId } = yield* partialSetup("Restore part");

    yield* restoreBefore(id, feedbackId);

    const f = (yield* getItem(id)).doc.feedback.find((entry) => entry.id === feedbackId);

    expect(f?.decision).toBe("restored");
    expect(f?.variants?.combined).toBeUndefined();
  }),
);
