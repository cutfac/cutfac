import { Effect, Schema } from "effect";
import { Toolkit } from "effect/ai";

import { filmToken } from "../core/compositionEdits.ts";
import { pickVariant, restoreBefore } from "../core/edits.ts";
import { InvalidRequest } from "../core/errors.ts";
import { loadHistory } from "../core/historyStore.ts";
import { IfMatch } from "../core/itemRevision.ts";
import { type Item, findFeedback } from "../core/items.ts";
import { applyVariantMerge, previewVariantMerge } from "../core/variantApply.ts";
import { PartPreview, PartRange, PartSide } from "../core/variantMergeSchema.ts";
import { McpRun, guardWrite } from "./runGuard.ts";
import { Id, describe, tool, toolRunner } from "./tool.ts";

const Request = { item: Id, feedbackId: Schema.NonEmptyString };

const Take = { ...Request, variantId: Schema.NonEmptyString };

const Match = Schema.optionalKey(
  IfMatch.annotate(
    describe(
      "From get_item: owner is doc.created (or an empty string if absent); include revisions.item and revisions.film as item and film to reject intervening edits.",
    ),
  ),
);

const Decision = {
  id: Id,
  feedbackId: Schema.NonEmptyString,
  revisions: Schema.Struct({
    item: Schema.String,
    film: Schema.String,
    history: Schema.String,
  }),
};

const PickVariant = tool("pick_variant", {
  description:
    "Keep a whole saved version as the result of an edit, replacing the current video. " +
    "Use the id from the request's variants.saved. To verify the take you saw, send its file and, if present, its revision.",
  parameters: Schema.Struct({
    ...Take,
    file: Schema.optionalKey(Schema.NonEmptyString),
    revision: Schema.optionalKey(Schema.NonEmptyString),
    ifMatch: Match,
  }),
  success: Schema.Struct({
    ...Decision,
    variantId: Schema.NonEmptyString,
    picked: Schema.optionalKey(Schema.String),
  }),
  overwrites: true,
});

const Merge = {
  ...Take,
  range: Schema.optionalKey(PartRange),
  choices: Schema.optionalKey(Schema.Record(Schema.String, PartSide)),
  split: Schema.optionalKey(Schema.Boolean),
};

const PreviewVariantMerge = tool("preview_variant_merge", {
  description:
    "Preview taking part of a saved version into the current composition without changing it. " +
    "Use the request's range or give frames from (inclusive) to until (exclusive). " +
    "For each preview item id, choose mine (current) or theirs (version). Set split to cut at eligible range edges. " +
    "Preview again with your choices before calling merge_variant.",
  parameters: Schema.Struct(Merge),
  success: PartPreview,
  readonly: true,
});

const MergeVariant = tool("merge_variant", {
  description:
    "Apply a ready preview_variant_merge to the current composition. Send the preview's top-level revision and the same range, choices and split. " +
    "If the video changed, preview again first.",
  parameters: Schema.Struct({
    ...Merge,
    revision: Schema.NonEmptyString,
    ifMatch: Match,
  }),
  success: Schema.Struct({
    ...Decision,
    variantId: Schema.NonEmptyString,
    revision: Schema.optionalKey(Schema.String),
    taken: Schema.Int,
  }),
  overwrites: true,
});

const RestoreEdit = tool("restore_edit", {
  description:
    "Roll back an edit to the video saved before the request. Saved versions stay available to pick again.",
  parameters: Schema.Struct({ ...Request, ifMatch: Match }),
  success: Schema.Struct({ ...Decision, decision: Schema.Literal("restored") }),
  overwrites: true,
});

const decisionResult = Effect.fnUntraced(function* (item: Item, feedbackId: string) {
  return {
    id: item.id,
    feedbackId,
    revisions: {
      item: item.revision,
      film: yield* filmToken(item),
      history: (yield* loadHistory(item)).revision,
    },
  };
});

export const VariantsToolkit = Toolkit.make(
  PickVariant,
  PreviewVariantMerge,
  MergeVariant,
  RestoreEdit,
);

export const variantsHandlers = VariantsToolkit.toLayer(
  Effect.gen(function* () {
    const mcpRun = yield* McpRun;
    const run = yield* toolRunner;

    const guard = (item: string, feedbackId: string) =>
      guardWrite(item, feedbackId).pipe(Effect.provideService(McpRun, mcpRun));

    return VariantsToolkit.of({
      pick_variant: ({ item, feedbackId, variantId, file, revision, ifMatch }) =>
        run.write(
          Effect.gen(function* () {
            if (revision !== undefined && file === undefined)
              return yield* new InvalidRequest({
                message: "Pass file alongside revision to verify a seen take.",
              });

            const seenTake = file === undefined ? undefined : { file, revision };

            const picked = yield* pickVariant(
              item,
              feedbackId,
              variantId,
              ifMatch,
              seenTake,
              guard(item, feedbackId),
            );

            const label = (yield* findFeedback(picked, feedbackId)).variants?.picked;

            return {
              ...(yield* decisionResult(picked, feedbackId)),
              variantId,
              ...(label !== undefined && { picked: label }),
            };
          }),
        ),

      preview_variant_merge: ({ item, feedbackId, variantId, ...options }) =>
        run(previewVariantMerge(item, feedbackId, variantId, options)),

      merge_variant: ({ item, feedbackId, variantId, ifMatch, ...options }) =>
        run.write(
          Effect.gen(function* () {
            const merged = yield* applyVariantMerge(
              item,
              feedbackId,
              variantId,
              options,
              guard(item, feedbackId),
              ifMatch,
            );

            return {
              ...(yield* decisionResult(merged.item, feedbackId)),
              variantId,
              ...(merged.revision !== undefined && { revision: merged.revision }),
              taken: merged.taken,
            };
          }),
        ),

      restore_edit: ({ item, feedbackId, ifMatch }) =>
        run.write(
          Effect.gen(function* () {
            const restored = yield* restoreBefore(
              item,
              feedbackId,
              ifMatch,
              guard(item, feedbackId),
            );

            return {
              ...(yield* decisionResult(restored, feedbackId)),
              decision: "restored" as const,
            };
          }),
        ),
    });
  }),
);
