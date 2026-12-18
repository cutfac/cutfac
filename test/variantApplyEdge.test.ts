import { expect } from "bun:test";

import { Effect, Option } from "effect";

import { type Composition, defineScene, defineVideo } from "../src/core/composition.ts";
import { revisionFile } from "../src/core/compositionRevision.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { Conflict, InvalidRequest } from "../src/core/errors.ts";
import { readHistory } from "../src/core/historyStore.ts";
import { createItem, getItem, mutateItem } from "../src/core/items.ts";
import { applyVariantMerge, previewVariantMerge } from "../src/core/variantApply.ts";
import { Workspace } from "../src/core/workspace.ts";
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

const historyCount = (id: string) =>
  Effect.gen(function* () {
    const item = yield* getItem(id);
    const history = yield* readHistory(item);

    return history.entries.length;
  });

const openSetup = Effect.fnUntraced(function* (title: string) {
  const item = yield* createItem({ title });
  const base = smallFilm("base");
  const baseRevision = yield* saveLive(item.id, base);

  const requested = yield* requestEdit(item.id, {
    media: base.output,
    timecode: 1,
    end: 2,
    variants: 2,
    body: "Change the second scene title",
  });

  const feedbackId = requested.feedback.id;
  const variantRevision = yield* saveLive(item.id, smallFilm("variant"));

  const { variant } = yield* saveVariant(
    item.id,
    feedbackId,
    "Variant",
    base.output,
    variantRevision,
  );

  return { id: item.id, base, baseRevision, feedbackId, variant, variantRevision };
});

const conflictSetup = Effect.fnUntraced(function* (title: string) {
  const opened = yield* openSetup(title);

  yield* resolveEdit(opened.id, opened.feedbackId, "One take");
  const manual = yield* saveLive(opened.id, smallFilm("manual"));

  return { ...opened, manual };
});

it.live(
  "previewing an open request that waits on versions sees the before state and applies once",
  () =>
    Effect.gen(function* () {
      const { id, feedbackId, variant, baseRevision, variantRevision } =
        yield* openSetup("Open merge");

      expect((yield* liveOf(id)).revision).toBe(variantRevision);

      const preview = yield* previewVariantMerge(id, feedbackId, variant.id);

      expect(preview.status).toBe("ready");

      if (preview.status !== "ready") return;

      expect(preview.revision).toBe(baseRevision);
      expect(preview.range).toEqual({ from: 30, until: 60 });
      expect(preview.taken).toBeGreaterThan(0);

      const result = yield* applyVariantMerge(id, feedbackId, variant.id, {
        revision: preview.revision,
      });

      const live = yield* liveOf(id);

      expect(result.taken).toBe(preview.taken);
      expect(result.revision).toBeDefined();
      expect(result.revision).toBe(live.revision);
      expect(live.film).toEqual(smallFilm("variant"));

      const f = (yield* getItem(id)).doc.feedback.find((entry) => entry.id === feedbackId);

      expect(f?.decision).toBe("approved");
      expect(f?.variants?.combined).toBe(live.revision);
    }),
);

it.live("previewing an open request fails like applying when a different edit is live", () =>
  Effect.gen(function* () {
    const { id, feedbackId, variant, variantRevision } = yield* openSetup("Different edit");

    yield* saveLive(id, smallFilm("other"));

    const previewError = yield* Effect.flip(previewVariantMerge(id, feedbackId, variant.id));

    expect(previewError).toBeInstanceOf(Conflict);
    expect(previewError.message).toBe(
      "A different edit is open. Save it as a version before comparing.",
    );

    const applyError = yield* Effect.flip(
      applyVariantMerge(id, feedbackId, variant.id, { revision: variantRevision }),
    );

    expect(applyError).toBeInstanceOf(Conflict);
    expect(applyError.message).toBe(previewError.message);
  }),
);

it.live("a corrupt variant base revision stops the fallback instead of trying before", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Corrupt base" });
    const base = smallFilm("base");
    const otherRevision = yield* saveLive(item.id, smallFilm("other"));

    yield* saveLive(item.id, base);

    const requested = yield* requestEdit(item.id, {
      media: base.output,
      timecode: 1,
      end: 2,
      variants: 2,
      body: "Change the second scene title",
    });

    const feedbackId = requested.feedback.id;
    const variantRevision = yield* saveLive(item.id, smallFilm("variant"));

    const { variant } = yield* saveVariant(
      item.id,
      feedbackId,
      "Variant",
      base.output,
      variantRevision,
    );

    yield* mutateItem(item.id, (doc) =>
      Effect.succeed({
        ...doc,
        feedback: doc.feedback.map((entry) =>
          entry.id !== feedbackId || entry.variants === undefined
            ? entry
            : {
                ...entry,
                variants: {
                  ...entry.variants,
                  saved: entry.variants.saved.map((saved) =>
                    saved.id === variant.id ? { ...saved, base: otherRevision } : saved,
                  ),
                },
              },
        ),
      }),
    );

    const ws = yield* Workspace;

    yield* ws.writeText(`${item.dir}/${revisionFile(otherRevision)}`, "not a saved edit");

    const preview = yield* previewVariantMerge(item.id, feedbackId, variant.id);

    expect(preview).toEqual({
      status: "unavailable",
      reason: "base",
      message:
        "Cutfac can't tell what this version was made from, so only the whole version can be picked.",
    });
  }),
);

it.live("applying with the default mine choice when nothing is taken changes nothing", () =>
  Effect.gen(function* () {
    const { id, feedbackId, variant, manual } = yield* conflictSetup("Kept current");
    const preview = yield* previewVariantMerge(id, feedbackId, variant.id);

    expect(preview.status).toBe("ready");

    if (preview.status !== "ready") return;

    expect(preview.taken).toBe(0);

    const entries = yield* historyCount(id);
    const before = (yield* getItem(id)).doc.feedback.find((entry) => entry.id === feedbackId);

    expect(before?.decision).toBeUndefined();
    expect(before?.variants?.combined).toBeUndefined();

    const result = yield* applyVariantMerge(id, feedbackId, variant.id, {
      revision: preview.revision,
    });

    expect(result.revision).toBeUndefined();
    expect(result.taken).toBe(0);
    expect((yield* liveOf(id)).revision).toBe(manual);
    expect(yield* historyCount(id)).toBe(entries);

    const after = (yield* getItem(id)).doc.feedback.find((entry) => entry.id === feedbackId);

    expect(after?.decision).toBeUndefined();
    expect(after?.variants?.combined).toBeUndefined();
  }),
);

it.live("merge rejects choices missing from the preview and ranges outside the film", () =>
  Effect.gen(function* () {
    const { id, feedbackId, variant, manual } = yield* conflictSetup("Bad inputs");
    const preview = yield* previewVariantMerge(id, feedbackId, variant.id);

    expect(preview.status).toBe("ready");

    if (preview.status !== "ready") return;

    const stale = yield* Effect.flip(
      applyVariantMerge(id, feedbackId, variant.id, {
        revision: preview.revision,
        choices: { nope: "theirs" },
      }),
    );

    expect(stale).toBeInstanceOf(InvalidRequest);
    expect(stale.message).toBe("Check the preview again: nope is no longer a choice.");

    for (const range of [
      { from: 30.5, until: 60 },
      { from: 30, until: 999 },
    ]) {
      const error = yield* Effect.flip(previewVariantMerge(id, feedbackId, variant.id, { range }));

      expect(error).toBeInstanceOf(InvalidRequest);
      expect(error.message).toBe("Select a range inside the film.");
    }

    expect((yield* liveOf(id)).revision).toBe(manual);
  }),
);
