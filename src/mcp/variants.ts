import { Effect, Schema } from "effect";
import { Toolkit } from "effect/ai";

import {
  type VariantMergeOptions,
  type VariantMergePreview,
  applyVariantMerge,
  previewVariantMerge,
} from "../core/variantApply.ts";
import { workOn } from "../plan.ts";
import { guardWrite } from "./runGuard.ts";
import { Id, describe, tool, toolRunner } from "./tool.ts";

const MergeSide = Schema.Literals(["mine", "theirs"]);

const MergeRange = Schema.Struct({ from: Schema.Finite, until: Schema.Finite });

const MergeLayer = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["text", "box", "image"]),
  mine: Schema.optional(Schema.String),
  theirs: Schema.optional(Schema.String),
});

const MergeItem = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["conflict", "edge"]),
  part: Schema.Literals(["shot", "footage", "voice", "look", "layer", "order", "music"]),
  scene: Schema.String,
  layer: Schema.optional(MergeLayer),
  mine: Schema.optional(MergeRange),
  theirs: Schema.optional(MergeRange),
  choice: MergeSide,
});

const PreviewReady = Schema.Struct({
  status: Schema.Literal("ready"),
  revision: Schema.String,
  base: Schema.String,
  baseFrom: Schema.Literals(["variant", "before", "request"]),
  range: MergeRange,
  rangeFrom: Schema.Literals(["request", "given"]),
  items: Schema.Array(MergeItem),
  taken: Schema.Finite,
  outside: Schema.Finite,
  changes: Schema.Array(MergeRange),
});

const PreviewUnavailable = Schema.Struct({
  status: Schema.Literal("unavailable"),
  reason: Schema.Literals([
    "format",
    "order",
    "ambiguous",
    "invalid",
    "file",
    "base",
    "range",
    "media",
  ]),
  message: Schema.String,
});

const PreviewResult = Schema.Union([PreviewReady, PreviewUnavailable]);

const mergeOptions = (body: {
  readonly range?: { readonly from: number; readonly until: number } | undefined;
  readonly choices?: Readonly<Record<string, "mine" | "theirs">> | undefined;
}): VariantMergeOptions => ({
  ...(body.range !== undefined && { range: body.range }),
  ...(body.choices !== undefined && { choices: body.choices }),
});

const withoutFilm = (preview: VariantMergePreview) => {
  if (preview.status !== "ready") return preview;
  const { film: _, ...rest } = preview;

  return rest;
};

const PreviewVariantPart = tool("preview_variant_part", {
  description:
    "Preview taking only part of a saved version: compare the version with the revision it was made from and the current video, " +
    "and show the changes inside range that would be applied while the rest of the current edits stay. " +
    "Use this when the user wants part of a version instead of the whole version. Call it first; if items is not empty, show them to the user before applying. " +
    'items lists conflicts (both changed the same thing) and edges (a version change crosses the range boundary); any item whose choice is not "theirs" keeps the current video. ' +
    "range is in global frames, and defaults to the request's selected range. Pass the returned revision to apply_variant_part.",
  parameters: Schema.Struct({
    item: Id,
    feedbackId: Schema.String,
    variantId: Schema.String,
    range: Schema.optional(
      MergeRange.annotate(
        describe("global frames [from, until) of the current film to take from the version"),
      ),
    ),
    choices: Schema.optional(
      Schema.Record(Schema.String, MergeSide).annotate(
        describe(
          'by item id: "mine" keeps the current video, "theirs" takes the version; items left out keep the current video',
        ),
      ),
    ),
  }),
  success: PreviewResult,
  readonly: true,
});

const ApplyVariantPart = tool("apply_variant_part", {
  description:
    "Apply only part of a saved version to the current video, keeping the other edits. " +
    "Call preview_variant_part first, show its items to the user if there are any, then pass the preview's revision; it fails if the video changed since that preview. " +
    'range is in global frames, and choices maps item ids to "mine" or "theirs". ' +
    "Returns the saved live revision and how many version changes were taken.",
  parameters: Schema.Struct({
    item: Id,
    feedbackId: Schema.String,
    variantId: Schema.String,
    revision: Schema.String.annotate(
      describe("the revision preview_variant_part returned for this preview"),
    ),
    range: Schema.optional(
      MergeRange.annotate(
        describe("global frames [from, until) of the current film to take from the version"),
      ),
    ),
    choices: Schema.optional(
      Schema.Record(Schema.String, MergeSide).annotate(
        describe(
          'by item id: "mine" keeps the current video, "theirs" takes the version; items left out keep the current video',
        ),
      ),
    ),
  }),
  success: Schema.Struct({
    ok: Schema.Literal(true),
    revision: Schema.String,
    taken: Schema.Finite,
  }),
});

export const VariantsToolkit = Toolkit.make(PreviewVariantPart, ApplyVariantPart);

export const variantsHandlers = VariantsToolkit.toLayer(
  Effect.gen(function* () {
    const run = yield* toolRunner;

    return VariantsToolkit.of({
      preview_variant_part: ({ item, feedbackId, variantId, range, choices }) =>
        run(
          previewVariantMerge(item, feedbackId, variantId, mergeOptions({ range, choices })).pipe(
            Effect.map(withoutFilm),
          ),
        ),

      apply_variant_part: ({ item, feedbackId, variantId, revision, range, choices }) =>
        run(
          Effect.gen(function* () {
            yield* workOn(item);

            yield* guardWrite(item, feedbackId);

            const options = { ...mergeOptions({ range, choices }), revision };
            const applied = yield* applyVariantMerge(item, feedbackId, variantId, options);

            return {
              ok: true as const,
              revision: applied.revision ?? options.revision,
              taken: applied.taken,
            };
          }),
        ),
    });
  }),
);
