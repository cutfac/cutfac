import { expect } from "bun:test";

import { Effect, Option } from "effect";

import { type Composition, defineScene, defineVideo } from "../src/core/composition.ts";
import { revisionFile } from "../src/core/compositionRevision.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { pickVariant, requestEdit, resolveEdit } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { Conflict } from "../src/core/errors.ts";
import { redo, undo } from "../src/core/history.ts";
import { readHistory } from "../src/core/historyStore.ts";
import { createItem, getItem, mutateItem } from "../src/core/items.ts";
import type { Variant } from "../src/core/schema.ts";
import { applyVariantMerge, previewVariantMerge } from "../src/core/variantApply.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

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

const sceneOf = (film: Composition, sceneId: string) =>
  film.scenes.find((scene) => scene.id === sceneId);

const withoutBase = (variant: Variant): Variant => ({
  id: variant.id,
  label: variant.label,
  file: variant.file,
  at: variant.at,
  ...(variant.revision !== undefined && { revision: variant.revision }),
});

const titleText = (film: Composition, sceneId: string) => {
  const scene = sceneOf(film, sceneId);
  const layer = scene?.layers.find((candidate) => candidate.id === "title");

  return layer?.kind === "text" ? layer.text : undefined;
};

const summerFilm = (): Composition =>
  defineVideo({
    version: 1,
    width: 180,
    height: 320,
    fps: { num: 30, den: 1 },
    output: "Master.mp4",
    scenes: Array.from({ length: 10 }, (_, index) =>
      defineScene({
        id: `scene-${String(index + 1).padStart(2, "0")}`,
        frames: 90,
        background: index % 2 === 0 ? "#101f3b" : "#faf2e0",
        layers: [
          {
            id: "title",
            kind: "text",
            text: `title ${index + 1}`,
            color: "#ffffff",
            x: 90,
            y: 220,
            toY: 210,
            size: 24,
          },
        ],
      }),
    ),
  });

interface Take {
  readonly label: string;
  readonly size: number;
  readonly y: number;
  readonly text: string;
}

const takes: ReadonlyArray<Take> = [
  { label: "제목 아래에 선", size: 26, y: 190, text: "지금 이 순간" },
  { label: "큰 제목과 윗선", size: 32, y: 200, text: "지금 이 순간" },
  { label: "두 줄로 강조", size: 34, y: 205, text: "지금\n이 순간" },
];

const takeFilm = (base: Composition, option: Take): Composition => ({
  ...base,
  scenes: base.scenes.map((scene, index) =>
    index !== 4
      ? scene
      : {
          ...scene,
          layers: scene.layers.map((layer) =>
            layer.id === "title" && layer.kind === "text"
              ? { ...layer, size: option.size, text: option.text, y: option.y, toY: option.y - 20 }
              : layer,
          ),
        },
  ),
});

const manualScene09 = (film: Composition): Composition => ({
  ...film,
  scenes: film.scenes.map((scene, index) =>
    index !== 8
      ? scene
      : {
          ...scene,
          layers: scene.layers.map((layer) =>
            layer.id === "title" && layer.kind === "text"
              ? { ...layer, text: "보드에서 고친 제목" }
              : layer,
          ),
        },
  ),
});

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

const smallSetup = Effect.fnUntraced(function* (title: string) {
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

  yield* resolveEdit(item.id, feedbackId, "One take");

  return { id: item.id, base, baseRevision, feedbackId, variant, variantRevision };
});

it.live(
  "part of a summer diary take keeps a later manual edit while the whole pick still overwrites it",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "여름 일기" });
      const id = item.id;
      const base = summerFilm();
      const baseRevision = yield* saveLive(id, base);

      const requested = yield* requestEdit(id, {
        media: base.output,
        timecode: 12,
        end: 15,
        variants: 3,
        body: "여기 자막을 ‘지금 이 순간’으로 바꾸고 크기를 키워서 위로 올려줘. 세 가지로 보여줘.",
      });

      const feedbackId = requested.feedback.id;
      const saved = [];

      for (const option of takes) {
        const revision = yield* saveLive(id, takeFilm(base, option));
        const { variant } = yield* saveVariant(id, feedbackId, option.label, base.output, revision);
        saved.push(variant);
      }

      yield* resolveEdit(id, feedbackId, "12~15초 자막의 크기와 위치를 다르게 구성했어요.");
      const chosen = saved[1];

      expect(chosen?.label).toBe("큰 제목과 윗선");

      const manual = manualScene09(base);
      const manualRevision = yield* saveLive(id, manual);
      const preview = yield* previewVariantMerge(id, feedbackId, chosen?.id ?? "");

      expect(preview.status).toBe("ready");

      if (preview.status !== "ready") return;

      expect(preview.baseFrom).toBe("variant");
      expect(preview.base).toBe(baseRevision);
      expect(preview.range).toEqual({ from: 360, until: 450 });
      expect(preview.rangeFrom).toBe("request");
      expect(preview.taken).toBeGreaterThan(0);
      expect(preview.revision).toBe(manualRevision);

      const { item: applied } = yield* applyVariantMerge(id, feedbackId, chosen?.id ?? "", {
        revision: preview.revision,
      });

      const merged = yield* liveOf(id);
      const variantFilm = takeFilm(base, takes[1]!);

      expect(merged.revision).toBe(preview.film.revision);
      expect(sceneOf(merged.film, "scene-05")).toEqual(sceneOf(variantFilm, "scene-05"));
      expect(sceneOf(merged.film, "scene-09")).toEqual(sceneOf(manual, "scene-09"));
      expect(sceneOf(merged.film, "scene-09")).not.toEqual(sceneOf(variantFilm, "scene-09"));

      const f = applied.doc.feedback.find((entry) => entry.id === feedbackId);

      expect(f?.decision).toBe("approved");
      expect(f?.variants?.combined).toBe(f?.context?.afterRevision);
      expect(f?.variants?.combined).toBe(merged.revision);

      yield* pickVariant(id, feedbackId, chosen?.id ?? "");
      const whole = yield* liveOf(id);

      expect(whole.film).toEqual(variantFilm);
      expect(
        (yield* getItem(id)).doc.feedback.find((entry) => entry.id === feedbackId)?.variants
          ?.combined,
      ).toBeUndefined();
    }),
);

it.live("conflicts and choices stay preview-only until applied", () =>
  Effect.gen(function* () {
    const { id, feedbackId, variant, baseRevision } = yield* smallSetup("Conflict");

    yield* saveLive(id, smallFilm("manual"));

    const before = yield* liveOf(id);
    const entries = yield* historyCount(id);
    const open = yield* previewVariantMerge(id, feedbackId, variant.id);

    expect(open.status).toBe("ready");

    if (open.status !== "ready") return;

    expect(open.baseFrom).toBe("variant");
    expect(open.base).toBe(baseRevision);
    expect(open.range).toEqual({ from: 30, until: 60 });
    expect(open.rangeFrom).toBe("request");

    const conflict = open.items.find((entry) => entry.kind === "conflict");

    expect(conflict).toBeDefined();

    if (conflict === undefined) return;

    expect(conflict.part).toBe("layer");
    expect(conflict.choice).toBe("mine");
    expect(conflict.layer).toMatchObject({
      id: "title",
      kind: "text",
      mine: "manual",
      theirs: "variant",
    });

    const chosenPreview = yield* previewVariantMerge(id, feedbackId, variant.id, {
      choices: { [conflict.id]: "theirs" },
    });

    expect(chosenPreview.status).toBe("ready");

    if (chosenPreview.status !== "ready") return;

    expect(chosenPreview.items.find((entry) => entry.id === conflict.id)?.choice).toBe("theirs");
    expect(chosenPreview.taken).toBeGreaterThan(0);
    expect((yield* liveOf(id)).revision).toBe(before.revision);
    expect(yield* historyCount(id)).toBe(entries);

    yield* applyVariantMerge(id, feedbackId, variant.id, {
      revision: chosenPreview.revision,
      choices: { [conflict.id]: "theirs" },
    });

    const merged = yield* liveOf(id);

    expect(titleText(merged.film, "scene-02")).toBe("variant");
    expect(titleText(merged.film, "scene-01")).toBe("first");
  }),
);

it.live("an old preview revision conflicts and leaves the video, then a new preview applies", () =>
  Effect.gen(function* () {
    const { id, feedbackId, variant } = yield* smallSetup("Stale preview");

    yield* saveLive(id, smallFilm("base", "manual first"));

    const first = yield* previewVariantMerge(id, feedbackId, variant.id);

    expect(first.status).toBe("ready");

    if (first.status !== "ready") return;

    const laterRevision = yield* saveLive(id, smallFilm("base", "later manual"));

    expect(laterRevision).not.toBe(first.revision);

    const conflict = yield* Effect.flip(
      applyVariantMerge(id, feedbackId, variant.id, { revision: first.revision }),
    );

    expect(conflict).toBeInstanceOf(Conflict);
    expect(conflict.message).toBe("The video changed since the preview. Check the preview again.");
    expect((yield* liveOf(id)).revision).toBe(laterRevision);

    const again = yield* previewVariantMerge(id, feedbackId, variant.id);

    expect(again.status).toBe("ready");

    if (again.status !== "ready") return;

    expect(again.revision).toBe(laterRevision);

    yield* applyVariantMerge(id, feedbackId, variant.id, { revision: again.revision });

    const merged = yield* liveOf(id);

    expect(titleText(merged.film, "scene-02")).toBe("variant");
    expect(titleText(merged.film, "scene-01")).toBe("later manual");
    expect(merged.revision).toBe(again.film.revision);
  }),
);

it.live(
  "one undo steps back over an applied part and redo returns to it, adding one history entry",
  () =>
    Effect.gen(function* () {
      const { id, feedbackId, variant } = yield* smallSetup("Undo part");

      yield* saveLive(id, smallFilm("base", "manual first"));

      const before = yield* liveOf(id);
      const entries = yield* historyCount(id);
      const preview = yield* previewVariantMerge(id, feedbackId, variant.id);

      expect(preview.status).toBe("ready");

      if (preview.status !== "ready") return;

      yield* applyVariantMerge(id, feedbackId, variant.id, { revision: preview.revision });

      const merged = yield* liveOf(id);

      expect(merged.revision).not.toBe(before.revision);
      expect(yield* historyCount(id)).toBe(entries + 1);

      yield* undo(id);

      const undone = yield* liveOf(id);

      expect(undone.revision).toBe(before.revision);
      expect(undone.film).toEqual(before.film);

      yield* redo(id);

      const redone = yield* liveOf(id);

      expect(redone.revision).toBe(merged.revision);
      expect(redone.film).toEqual(merged.film);
    }),
);

it.live("versions without a usable base fall back to before, or report base or file", () =>
  Effect.gen(function* () {
    const old = yield* smallSetup("Old base");

    yield* mutateItem(old.id, (doc) =>
      Effect.succeed({
        ...doc,
        feedback: doc.feedback.map((entry) =>
          entry.id !== old.feedbackId || entry.variants === undefined
            ? entry
            : {
                ...entry,
                variants: {
                  ...entry.variants,
                  saved: entry.variants.saved.map(withoutBase),
                },
              },
        ),
      }),
    );

    const fromBefore = yield* previewVariantMerge(old.id, old.feedbackId, old.variant.id);

    expect(fromBefore.status).toBe("ready");

    if (fromBefore.status !== "ready") return;

    expect(fromBefore.baseFrom).toBe("before");
    expect(fromBefore.base).toBe(old.baseRevision);

    const lost = yield* smallSetup("Lost base");
    const item = yield* getItem(lost.id);
    const request = item.doc.feedback.find((entry) => entry.id === lost.feedbackId);

    const revisions = new Set(
      [lost.variant.base, request?.context?.beforeRevision, request?.context?.revision].filter(
        (revision): revision is string => revision !== undefined,
      ),
    );

    expect(revisions.size).toBeGreaterThan(0);

    const ws = yield* Workspace;
    yield* Effect.forEach(
      [...revisions],
      (revision) => ws.remove(`${item.dir}/${revisionFile(revision)}`),
      { discard: true },
    );

    const missing = yield* previewVariantMerge(lost.id, lost.feedbackId, lost.variant.id);

    expect(missing).toEqual({
      status: "unavailable",
      reason: "base",
      message:
        "Cutfac can't tell what this version was made from, so only the whole version can be picked.",
    });

    const fileItem = yield* createItem({ title: "File versions" });
    const video = "video.mp4";

    yield* ws.writeText(`${fileItem.dir}/${video}`, "first");
    const requested = yield* requestEdit(fileItem.id, { body: "Try", media: video, variants: 2 });

    yield* ws.writeText(`${fileItem.dir}/${video}`, "take");
    const { variant } = yield* saveVariant(fileItem.id, requested.feedback.id, "Take");
    const file = yield* previewVariantMerge(fileItem.id, requested.feedback.id, variant.id);

    expect(file).toEqual({
      status: "unavailable",
      reason: "file",
      message: "This version was saved as a file, so only the whole version can be picked.",
    });
  }),
);
