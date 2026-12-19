import { Effect, Schema } from "effect";
import { Toolkit } from "effect/ai";

import {
  type VariantMergeOptions,
  type VariantMergePreview,
  applyVariantMerge,
  previewVariantMerge,
} from "../core/variantApply.ts";
import { PartRange, PartSide, PartSummary } from "../core/variantMergeSchema.ts";
import { workOn } from "../plan.ts";
import { McpRun, guardWrite } from "./runGuard.ts";
import { Id, describe, tool, toolRunner } from "./tool.ts";

const mergeOptions = (body: {
  readonly range?: { readonly from: number; readonly until: number } | undefined;
  readonly choices?: Readonly<Record<string, "mine" | "theirs">> | undefined;
  readonly split?: boolean | undefined;
}): VariantMergeOptions => ({
  ...(body.range !== undefined && { range: body.range }),
  ...(body.choices !== undefined && { choices: body.choices }),
  ...(body.split !== undefined && { split: body.split }),
});

const withoutFilm = (preview: VariantMergePreview) => {
  if (preview.status !== "ready") return preview;
  const { film: _, ...rest } = preview;

  return rest;
};

const SPLIT_DESCRIPTION =
  "Cut the current film first where a version change crosses the range edge (the returned cuts), so only the part inside is taken; the cut and the change undo in one step.";

const PreviewVariantPart = tool("preview_variant_part", {
  description:
    "Preview taking only part of a saved version: compare the version with the revision it was made from and the current video, " +
    "and show the changes inside range that would be applied while the rest of the current edits stay. " +
    "Use this when the user wants part of a version instead of the whole version. Call it first; if items is not empty, show them to the user before applying. " +
    'items lists conflicts (both changed the same thing) and edges (a version change crosses the range boundary); any item whose choice is not "theirs" keeps the current video. ' +
    `range is in global frames, and defaults to the request's selected range. Pass the returned revision to apply_variant_part. ${SPLIT_DESCRIPTION}`,
  parameters: Schema.Struct({
    item: Id,
    feedbackId: Schema.String,
    variantId: Schema.String,
    range: Schema.optional(
      PartRange.annotate(
        describe("global frames [from, until) of the current film to take from the version"),
      ),
    ),
    choices: Schema.optional(
      Schema.Record(Schema.String, PartSide).annotate(
        describe(
          'by item id: "mine" keeps the current video, "theirs" takes the version; items left out keep the current video',
        ),
      ),
    ),
    split: Schema.optional(Schema.Boolean.annotate(describe(SPLIT_DESCRIPTION))),
  }),
  success: PartSummary,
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
      PartRange.annotate(
        describe("global frames [from, until) of the current film to take from the version"),
      ),
    ),
    choices: Schema.optional(
      Schema.Record(Schema.String, PartSide).annotate(
        describe(
          'by item id: "mine" keeps the current video, "theirs" takes the version; items left out keep the current video',
        ),
      ),
    ),
    split: Schema.optional(Schema.Boolean.annotate(describe(SPLIT_DESCRIPTION))),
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
    const mcpRun = yield* McpRun;
    const run = yield* toolRunner;

    return VariantsToolkit.of({
      preview_variant_part: ({ item, feedbackId, variantId, range, choices, split }) =>
        run(
          previewVariantMerge(
            item,
            feedbackId,
            variantId,
            mergeOptions({ range, choices, split }),
          ).pipe(Effect.map(withoutFilm)),
        ),

      apply_variant_part: ({ item, feedbackId, variantId, revision, range, choices, split }) =>
        run(
          Effect.gen(function* () {
            yield* workOn(item);

            yield* guardWrite(item, feedbackId).pipe(Effect.provideService(McpRun, mcpRun));

            const options = { ...mergeOptions({ range, choices, split }), revision };

            const applied = yield* applyVariantMerge(
              item,
              feedbackId,
              variantId,
              options,
              guardWrite(item, feedbackId).pipe(Effect.provideService(McpRun, mcpRun)),
            );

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
