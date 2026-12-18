import { expect } from "bun:test";

import { Effect, Option, Schema } from "effect";

import { type Composition, defineScene, defineVideo, sources } from "../src/core/composition.ts";
import type { Visual } from "../src/core/compositionScene.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { redo, undo } from "../src/core/history.ts";
import { readHistory } from "../src/core/historyStore.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { applyVariantMerge, previewVariantMerge } from "../src/core/variantApply.ts";
import { PartPreview } from "../src/core/variantMergeSchema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";
import { apply } from "./variantMergeSupport.ts";

const it = testEffect(tempWorkspace());

const diaryFilm = (options: {
  readonly video?: string;
  readonly music?: number;
  readonly caption?: string;
  readonly manual?: boolean;
}): Composition =>
  defineVideo({
    version: 1,
    width: 180,
    height: 320,
    fps: { num: 30, den: 1 },
    output: "Master.mp4",
    ...(options.music !== undefined && {
      music: { src: "references/score.m4a", volume: options.music },
    }),
    scenes: Array.from({ length: 10 }, (_, index) => {
      const layers: Visual[] = [
        {
          id: "title",
          kind: "text",
          text:
            options.manual === true && index === 8 ? "보드에서 고친 제목" : `title ${index + 1}`,
          color: "#ffffff",
          x: 90,
          y: 220,
          size: 24,
        },
      ];

      if (options.caption !== undefined && index === 3)
        layers.push({
          id: "caption",
          kind: "text",
          text: options.caption,
          color: "#ffffff",
          x: 90,
          y: 100,
          size: 20,
        });

      return defineScene({
        id: `scene-${String(index + 1).padStart(2, "0")}`,
        frames: 90,
        background: index % 2 === 0 ? "#101f3b" : "#faf2e0",
        ...(options.video !== undefined &&
          index === 3 && { video: { src: options.video, offset: 0, volume: 0 } }),
        layers,
      });
    }),
  });

const retimedFilm = (video: string): Composition =>
  defineVideo({
    version: 1,
    width: 180,
    height: 320,
    fps: { num: 30, den: 1 },
    output: "Master.mp4",
    scenes: [
      ...Array.from({ length: 8 }, (_, index) =>
        defineScene({
          id: `scene-${String(index + 1).padStart(2, "0")}`,
          frames: 30,
          background: "#101f3b",
          layers: [],
        }),
      ),
      defineScene({
        id: "scene-09",
        frames: 180,
        background: "#101f3b",
        video: { src: video, offset: 0, volume: 0 },
        layers: [],
      }),
      defineScene({
        id: "scene-10",
        frames: 30,
        background: "#faf2e0",
        layers: [],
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

const feedbackOf = (id: string, feedbackId: string) =>
  Effect.gen(function* () {
    const item = yield* getItem(id);

    return item.doc.feedback.find((entry) => entry.id === feedbackId);
  });

const sceneOf = (film: Composition, sceneId: string) => {
  const scene = film.scenes.find((entry) => entry.id === sceneId);

  if (scene === undefined) throw new Error(`Missing scene ${sceneId}`);

  return scene;
};

const textOf = (film: Composition, sceneId: string, layerId: string) => {
  const layer = sceneOf(film, sceneId).layers.find((entry) => entry.id === layerId);

  return layer?.kind === "text" ? layer.text : undefined;
};

const variantSetup = Effect.fnUntraced(function* (options: {
  readonly title: string;
  readonly base: Composition;
  readonly variant: Composition;
  readonly current: Composition;
  readonly timecode: number;
  readonly end: number;
}) {
  const item = yield* createItem({ title: options.title });
  const { id } = item;
  const ws = yield* Workspace;

  for (const src of new Set([
    ...sources(options.base),
    ...sources(options.variant),
    ...sources(options.current),
  ]))
    yield* ws.writeText(`${item.dir}/${src}`, "source");

  yield* saveFilm(item, options.base, undefined);

  const requested = yield* requestEdit(id, {
    media: options.base.output,
    timecode: options.timecode,
    end: options.end,
    variants: 2,
    body: "Change the take",
  });

  const feedbackId = requested.feedback.id;

  const variantRevision = yield* saveLive(id, options.variant);

  const { variant } = yield* saveVariant(
    id,
    feedbackId,
    "Variant",
    options.base.output,
    variantRevision,
  );

  yield* resolveEdit(id, feedbackId, "One take");

  const currentRevision = yield* saveLive(id, options.current);

  return { id, feedbackId, variant, currentRevision };
});

it.live(
  "splitting at the range edge takes only the part of a changed shot inside it, and one undo reverts both",
  () =>
    Effect.gen(function* () {
      const base = diaryFilm({ video: "a.mp4" });
      const variantFilm = diaryFilm({ video: "b.mp4" });
      const currentFilm = diaryFilm({ video: "a.mp4", manual: true });

      const { id, feedbackId, variant, currentRevision } = yield* variantSetup({
        title: "Split footage",
        base,
        variant: variantFilm,
        current: currentFilm,
        timecode: 9,
        end: 10.5,
      });

      const plain = yield* previewVariantMerge(id, feedbackId, variant.id);

      expect(plain.status).toBe("ready");

      if (plain.status !== "ready") return;

      expect(plain.range).toEqual({ from: 270, until: 315 });
      expect(plain.revision).toBe(currentRevision);
      expect(plain.items).toHaveLength(1);

      const edge = plain.items[0];

      expect(edge?.kind).toBe("edge");
      expect(edge?.part).toBe("footage");
      expect(edge?.mine).toEqual({ from: 270, until: 360 });
      expect(edge?.choice).toBe("mine");
      expect(plain.cuts).toEqual([315]);
      expect(plain.taken).toBe(0);

      const decoded = yield* Schema.decodeUnknownEffect(PartPreview)(
        JSON.parse(JSON.stringify(plain)),
      );

      expect(decoded.status).toBe("ready");

      if (decoded.status === "ready") expect(decoded.cuts).toEqual([315]);

      const split = yield* previewVariantMerge(id, feedbackId, variant.id, { split: true });

      expect(split.status).toBe("ready");

      if (split.status !== "ready") return;

      expect(split.cuts).toEqual([315]);
      expect(split.items).toEqual([]);
      expect(split.revision).toBe(currentRevision);
      expect(split.taken).toBeGreaterThan(0);

      const before = yield* liveOf(id);
      const entries = yield* historyCount(id);

      yield* applyVariantMerge(id, feedbackId, variant.id, {
        revision: split.revision,
        split: true,
      });

      const merged = yield* liveOf(id);

      expect(yield* historyCount(id)).toBe(entries + 1);
      expect(merged.film.scenes.map((scene) => scene.id)).toEqual(
        apply(currentFilm, { kind: "split", at: 315 }).scenes.map((scene) => scene.id),
      );
      expect(sceneOf(merged.film, "scene-04").frames).toBe(45);
      expect(sceneOf(merged.film, "scene-04").video?.src).toBe("b.mp4");
      expect(sceneOf(merged.film, "scene-04-2").frames).toBe(45);
      expect(sceneOf(merged.film, "scene-04-2").video?.src).toBe("a.mp4");
      expect(textOf(merged.film, "scene-09", "title")).toBe("보드에서 고친 제목");

      const approved = yield* feedbackOf(id, feedbackId);

      expect(approved?.decision).toBe("approved");
      expect(approved?.variants?.combined).toBe(merged.revision);

      yield* undo(id);

      const undone = yield* liveOf(id);

      expect(undone.revision).toBe(before.revision);
      expect(undone.film).toEqual(before.film);

      const undoneFeedback = yield* feedbackOf(id, feedbackId);

      expect(undoneFeedback?.decision).toBe("restored");
      expect(undoneFeedback?.variants?.combined).toBeUndefined();

      yield* redo(id);

      const redone = yield* liveOf(id);

      expect(redone.revision).toBe(merged.revision);
      expect(redone.film).toEqual(merged.film);

      const redoneFeedback = yield* feedbackOf(id, feedbackId);

      expect(redoneFeedback?.decision).toBe("approved");
      expect(redoneFeedback?.variants?.combined).toBe(merged.revision);
      expect(redoneFeedback?.context?.afterRevision).toBe(merged.revision);
    }),
);

it.live("splitting also resolves a caption changed only by the version across the range edge", () =>
  Effect.gen(function* () {
    const base = diaryFilm({ caption: "old" });
    const variantFilm = diaryFilm({ caption: "new" });
    const currentFilm = diaryFilm({ caption: "old", manual: true });

    const { id, feedbackId, variant } = yield* variantSetup({
      title: "Split caption",
      base,
      variant: variantFilm,
      current: currentFilm,
      timecode: 9,
      end: 10.5,
    });

    const plain = yield* previewVariantMerge(id, feedbackId, variant.id);

    expect(plain.status).toBe("ready");

    if (plain.status !== "ready") return;

    expect(plain.items).toHaveLength(1);
    expect(plain.items[0]).toMatchObject({
      kind: "edge",
      part: "layer",
      mine: { from: 270, until: 360 },
      layer: { id: "caption", kind: "text", mine: "old", theirs: "new" },
    });
    expect(plain.cuts).toEqual([315]);

    const split = yield* previewVariantMerge(id, feedbackId, variant.id, { split: true });

    expect(split.status).toBe("ready");

    if (split.status !== "ready") return;

    expect(split.cuts).toEqual([315]);
    expect(split.items).toEqual([]);
    expect(split.taken).toBe(1);
    expect(sceneOf(split.film.film, "scene-04").frames).toBe(45);
    expect(textOf(split.film.film, "scene-04", "caption")).toBe("new");
    expect(sceneOf(split.film.film, "scene-04-2").frames).toBe(45);
    expect(textOf(split.film.film, "scene-04-2", "caption")).toBe("old");
  }),
);

it.live("a cut that cannot divide a retimed shot is not offered or saved", () =>
  Effect.gen(function* () {
    const base = retimedFilm("a.mp4");

    const variantFilm = apply(base, {
      kind: "speed",
      range: { from: 240, until: 420 },
      rate: 2,
    });

    const currentFilm = defineVideo({
      ...base,
      scenes: base.scenes.map((scene, index) =>
        index !== 0 ? scene : { ...scene, background: "#223344" },
      ),
    });

    const { id, feedbackId, variant } = yield* variantSetup({
      title: "Retimed split",
      base,
      variant: variantFilm,
      current: currentFilm,
      timecode: 8.5,
      end: 9.5,
    });

    const plain = yield* previewVariantMerge(id, feedbackId, variant.id);

    expect(plain.status).toBe("ready");

    if (plain.status !== "ready") return;

    expect(plain.range).toEqual({ from: 255, until: 285 });
    expect(plain.items).toHaveLength(1);
    expect(plain.items[0]).toMatchObject({
      kind: "edge",
      part: "shot",
      mine: { from: 240, until: 420 },
    });
    expect(plain.cuts).toEqual([]);
    expect(plain.taken).toBe(0);
    expect(yield* previewVariantMerge(id, feedbackId, variant.id, { split: true })).toEqual(plain);

    const before = yield* liveOf(id);
    const entries = yield* historyCount(id);

    const applied = yield* applyVariantMerge(id, feedbackId, variant.id, {
      revision: plain.revision,
      split: true,
    });

    const after = yield* liveOf(id);

    expect(applied.taken).toBe(0);
    expect(applied.revision).toBeUndefined();
    expect(after.revision).toBe(before.revision);
    expect(after.film).toEqual(before.film);
    expect(yield* historyCount(id)).toBe(entries);
  }),
);

it.live("already-cut edges and music-only edges make no cuts and split changes nothing", () =>
  Effect.gen(function* () {
    const cutCurrent = apply(diaryFilm({ video: "a.mp4", manual: true }), {
      kind: "split",
      at: 315,
    });

    const alreadyCut = yield* variantSetup({
      title: "Already cut",
      base: diaryFilm({ video: "a.mp4" }),
      variant: diaryFilm({ video: "b.mp4" }),
      current: cutCurrent,
      timecode: 9,
      end: 10.5,
    });

    const plainCut = yield* previewVariantMerge(
      alreadyCut.id,
      alreadyCut.feedbackId,
      alreadyCut.variant.id,
    );

    expect(plainCut.status).toBe("ready");

    if (plainCut.status !== "ready") return;

    expect(plainCut.items).toEqual([]);
    expect(plainCut.cuts).toEqual([]);
    expect(
      yield* previewVariantMerge(alreadyCut.id, alreadyCut.feedbackId, alreadyCut.variant.id, {
        split: true,
      }),
    ).toEqual(plainCut);

    const music = yield* variantSetup({
      title: "Music edge",
      base: diaryFilm({ music: 0.4 }),
      variant: diaryFilm({ music: 0.2 }),
      current: diaryFilm({ music: 0.4, manual: true }),
      timecode: 9,
      end: 10.5,
    });

    const plainMusic = yield* previewVariantMerge(music.id, music.feedbackId, music.variant.id);

    expect(plainMusic.status).toBe("ready");

    if (plainMusic.status !== "ready") return;

    expect(plainMusic.items).toHaveLength(1);
    expect(plainMusic.items[0]).toMatchObject({
      kind: "edge",
      part: "music",
      mine: { from: 0, until: 900 },
    });
    expect(plainMusic.cuts).toEqual([]);
    expect(
      yield* previewVariantMerge(music.id, music.feedbackId, music.variant.id, { split: true }),
    ).toEqual(plainMusic);
  }),
);
