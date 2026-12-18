import { expect } from "bun:test";

import { Effect, Layer, Option, Schema } from "effect";

import {
  type Composition,
  defineScene,
  defineVideo,
  LiveComposition,
} from "../src/core/composition.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { PartPreview, PartSummary } from "../src/core/variantMergeSchema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { mcpServer, upToDateAgents } from "./mcpClient.ts";
import { boardServer, decodedOf } from "./routeSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("variants"), fakeAgents));

const smallFilm = (second: string): Composition =>
  defineVideo({
    version: 1,
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    output: "Master.mp4",
    scenes: [
      defineScene({ id: "scene-01", frames: 30, background: "#111111", layers: [] }),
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

const conflictSetup = Effect.fnUntraced(function* (title: string) {
  const item = yield* createItem({ title });
  const base = smallFilm("base");

  yield* saveFilm(item, base, undefined);

  const requested = yield* requestEdit(item.id, {
    media: base.output,
    timecode: 1,
    end: 2,
    variants: 2,
    body: "Change the second scene title",
  });

  const feedbackId = requested.feedback.id;
  const revision = yield* saveLive(item.id, smallFilm("variant"));
  const { variant } = yield* saveVariant(item.id, feedbackId, "Variant", base.output, revision);

  yield* resolveEdit(item.id, feedbackId, "One take");
  yield* saveLive(item.id, smallFilm("manual"));

  return { id: item.id, feedbackId, variantId: variant.id };
});

const footageFilm = (src: string): Composition =>
  defineVideo({
    version: 1,
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    output: "Master.mp4",
    scenes: [
      defineScene({ id: "scene-01", frames: 30, background: "#111111", layers: [] }),
      defineScene({
        id: "scene-02",
        frames: 30,
        background: "#222222",
        video: { src, offset: 0, volume: 0 },
        layers: [],
      }),
    ],
  });

const splitSetup = Effect.fnUntraced(function* (title: string) {
  const ws = yield* Workspace;
  const item = yield* createItem({ title });
  const base = footageFilm("a.mp4");

  yield* ws.writeText(`${item.dir}/a.mp4`, "a");
  yield* ws.writeText(`${item.dir}/b.mp4`, "b");
  yield* saveFilm(item, base, undefined);

  const requested = yield* requestEdit(item.id, {
    media: base.output,
    timecode: 1.5,
    end: 2,
    variants: 2,
    body: "Change the second scene footage",
  });

  const feedbackId = requested.feedback.id;
  const revision = yield* saveLive(item.id, footageFilm("b.mp4"));
  const { variant } = yield* saveVariant(item.id, feedbackId, "Variant", base.output, revision);

  yield* resolveEdit(item.id, feedbackId, "One take");

  return { id: item.id, feedbackId, variantId: variant.id };
});

const Range = Schema.Struct({ from: Schema.Finite, until: Schema.Finite });

const ToolPreview = Schema.Struct({
  status: Schema.Literal("ready"),
  revision: Schema.String,
  base: Schema.String,
  baseFrom: Schema.String,
  range: Range,
  rangeFrom: Schema.String,
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      kind: Schema.String,
      part: Schema.String,
      scene: Schema.String,
      choice: Schema.String,
    }),
  ),
  taken: Schema.Finite,
  outside: Schema.Finite,
  changes: Schema.Array(Range),
  film: Schema.optional(Schema.Unknown),
});

const titleText = (film: Composition, sceneId: string) => {
  const scene = film.scenes.find((entry) => entry.id === sceneId);
  const layer = scene?.layers.find((candidate) => candidate.id === "title");

  return layer?.kind === "text" ? layer.text : undefined;
};

it.live("the merge routes preview a partial version and apply the chosen conflict side", () =>
  Effect.gen(function* () {
    const { id, feedbackId, variantId } = yield* conflictSetup("Merge routes");
    const { sendJson } = yield* boardServer();

    const previewResponse = yield* sendJson("POST", `/api/item/edit/merge/preview?id=${id}`, {
      feedbackId,
      variantId,
    });

    expect(previewResponse.status).toBe(200);

    const preview = yield* decodedOf(
      Schema.Struct({
        ...ToolPreview.fields,
        film: LiveComposition,
      }),
      previewResponse,
    );

    const conflict = preview.items.find((entry) => entry.kind === "conflict");

    expect(conflict?.part).toBe("layer");
    expect(conflict?.choice).toBe("mine");
    expect(preview.range).toEqual({ from: 30, until: 60 });
    expect(preview.taken).toBe(0);

    const applyResponse = yield* sendJson("POST", `/api/item/edit/merge?id=${id}`, {
      feedbackId,
      variantId,
      revision: preview.revision,
      choices: { [conflict?.id ?? ""]: "theirs" },
    });

    expect(applyResponse.status).toBe(200);
    const applied = yield* decodedOf(Schema.Struct({ id: Schema.String }), applyResponse);

    expect(applied.id).toBe(id);

    const live = yield* liveOf(id);

    expect(titleText(live.film, "scene-02")).toBe("variant");

    const item = yield* getItem(id);
    const f = item.doc.feedback.find((entry) => entry.id === feedbackId);

    expect(f?.decision).toBe("approved");
    expect(f?.variants?.combined).toBe(f?.context?.afterRevision);
  }),
);

it.live("the variant tools preview without the film and apply with the preview revision", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;

    yield* upToDateAgents;
    const server = yield* mcpServer(ws.root);
    const { id, feedbackId, variantId } = yield* conflictSetup("Merge MCP");

    const preview = yield* server.call(
      "preview_variant_part",
      { item: id, feedbackId, variantId },
      ToolPreview,
    );

    expect(preview.status).toBe("ready");
    expect(preview.film).toBeUndefined();
    expect(preview.range).toEqual({ from: 30, until: 60 });
    expect(preview.taken).toBe(0);

    const conflict = preview.items.find((entry) => entry.kind === "conflict");

    const applied = yield* server.call(
      "apply_variant_part",
      {
        item: id,
        feedbackId,
        variantId,
        revision: preview.revision,
        choices: { [conflict?.id ?? ""]: "theirs" },
      },
      Schema.Struct({ ok: Schema.Boolean, revision: Schema.String, taken: Schema.Finite }),
    );

    const live = yield* liveOf(id);

    expect(applied.ok).toBe(true);
    expect(applied.taken).toBeGreaterThan(0);
    expect(applied.revision).toBe(live.revision);
    expect(titleText(live.film, "scene-02")).toBe("variant");

    const item = yield* getItem(id);
    const f = item.doc.feedback.find((entry) => entry.id === feedbackId);

    expect(f?.variants?.combined).toBe(live.revision);
  }),
);

it.live("apply_variant_part with split saves the same film as the board merge route", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { id, feedbackId, variantId } = yield* splitSetup("Merge split MCP");
    const { sendJson } = yield* boardServer();

    const previewResponse = yield* sendJson("POST", `/api/item/edit/merge/preview?id=${id}`, {
      feedbackId,
      variantId,
      split: true,
    });

    expect(previewResponse.status).toBe(200);

    const boardPreview = yield* decodedOf(PartPreview, previewResponse);

    expect(boardPreview.status).toBe("ready");

    if (boardPreview.status !== "ready") return;

    expect(boardPreview.range).toEqual({ from: 45, until: 60 });
    expect(boardPreview.cuts).toEqual([45]);
    expect(boardPreview.film.film.scenes.map((scene) => scene.id)).toEqual([
      "scene-01",
      "scene-02",
      "scene-02-2",
    ]);
    expect(boardPreview.film.film.scenes[1]?.frames).toBe(15);
    expect(boardPreview.film.film.scenes[1]?.video?.src).toBe("a.mp4");
    expect(boardPreview.film.film.scenes[2]?.frames).toBe(15);
    expect(boardPreview.film.film.scenes[2]?.video?.src).toBe("b.mp4");

    yield* upToDateAgents;
    const server = yield* mcpServer(ws.root);

    const preview = yield* server.call(
      "preview_variant_part",
      { item: id, feedbackId, variantId, split: true },
      PartSummary,
    );

    expect(preview.status).toBe("ready");

    if (preview.status !== "ready") return;

    expect(preview.cuts).toEqual([45]);
    expect(preview.items).toEqual([]);

    const applied = yield* server.call(
      "apply_variant_part",
      { item: id, feedbackId, variantId, revision: preview.revision, split: true },
      Schema.Struct({ ok: Schema.Boolean, revision: Schema.String, taken: Schema.Finite }),
    );

    const live = yield* liveOf(id);

    expect(applied.ok).toBe(true);
    expect(applied.taken).toBeGreaterThan(0);
    expect(applied.revision).toBe(boardPreview.film.revision);
    expect(live.revision).toBe(boardPreview.film.revision);
    expect(live.film).toEqual(boardPreview.film.film);
  }),
);
