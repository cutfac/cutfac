import { Effect, Option, Schema } from "effect";
import { Toolkit } from "effect/ai";

import { CanvasApplied, CanvasEdit } from "../core/canvasChange.ts";
import { canvasSelection, CanvasSelectionView } from "../core/canvasLayout.ts";
import { liveComposition } from "../core/compositionStore.ts";
import { resolveEditWithCanvas } from "../core/edits.ts";
import { saveVariant, variantSave } from "../core/editVariants.ts";
import { InvalidRequest } from "../core/errors.ts";
import { findFeedback, getItem, openFeedback } from "../core/items.ts";
import { PlanningResult } from "../core/planningResult.ts";
import { readPlanning } from "../core/planningStore.ts";
import { Feedback } from "../core/schema.ts";
import { figureStyles } from "../core/storyboard.ts";
import { styleCheckNeeded } from "../core/styleCheckStore.ts";
import { Variant } from "../core/variantSchema.ts";
import { Workspace } from "../core/workspace.ts";
import { workOn } from "../plan.ts";
import { ComposeMemory } from "./composeMemory.ts";
import { PointerDetails, pointerDetailsForCall } from "./pointerDetails.ts";
import { McpRun, guardWrite } from "./runGuard.ts";
import { AbsDir, Id, Ok, describe, tool, toolRunner } from "./tool.ts";

const OpenFeedbackEntry = Schema.Struct({
  item: Schema.String,
  title: Schema.String,
  absDir: AbsDir,
  pointerDetails: Schema.optionalKey(PointerDetails),
  canvas: Schema.optional(
    CanvasSelectionView.annotate(
      describe(
        "for a canvas request: the selected items now, plus missing and changed ids; get_item.canvas has the whole layout",
      ),
    ),
  ),
  feedback: Feedback,
});

const ResolveResult = Schema.Struct({
  ...Ok.fields,
  canvas: Schema.optional(CanvasApplied),
});

const ListOpenFeedback = tool("list_open_feedback", {
  description:
    "All unresolved edit requests the user left on the board, across items. Each can target a time range " +
    "(timecode → end, seconds) and a region (x, y, w, h as fractions of the frame at `at` seconds). " +
    "context holds item-relative files prepared for you: clip (the range), frame (red box = region), before (saved copy). " +
    "pointerDetails describes live, read-only videos attached to this request by message id. " +
    "A part includes saved excerpt and frame paths when available. part.now gives its current position in seconds or reports gone or unknown. " +
    "variants.wanted asks for that many versions to compare (see save_variant); variants.saved lists the ones saved so far. " +
    "For a planning request, return the structured result in resolve_feedback.planning. " +
    "A request with canvas includes a canvas view of its selection (whole when the whole canvas is targeted, missing for ids gone, changedSinceRequest for items changed since it was sent); get_item.canvas has the full layout. " +
    "Cutfac refuses writes to a request that is `waiting`, or whose `run` belongs to another live board run (`owned`), even if the user asks; cancel or stop it on the board first. A run's own request is not affected.",
  success: Schema.Struct({ feedback: Schema.Array(OpenFeedbackEntry) }),
  readonly: true,
});

const ResolveFeedback = tool("resolve_feedback", {
  description:
    "Mark a request as complete and describe what you delivered, including text-only answers, edits and reference downloads. " +
    "When you need the user's answer, ask in your reply and leave the request open. A request the user already closed keeps their resolution. " +
    "Only edited media gets an 'after' version to compare and approve. Leave a downloaded reference in references/. " +
    "With versions saved by save_variant, the media goes back to how it was until the user picks one on the board.",
  parameters: Schema.Struct({
    item: Id,
    feedbackId: Schema.String,
    resolution: Schema.String,
    planning: Schema.optional(
      PlanningResult.annotate(
        describe(
          `Supply ideas, outline, concepts, selected shot changes, or alternatives (2 to 4 titled change sets). For composition, give each shot its complete figures in frame fractions; rect/ellipse/text x,y = top-left corner. ${figureStyles} Arrow/line bend is the sideways offset at the midpoint as a fraction of frame width; positive bends left from start to end. In changes, omit figures to keep them or use [] to clear. For storyboard.styleFrames supply only frames for selected numbers, with item-relative artwork paths.`,
        ),
      ),
    ),
    suggestion: Schema.optional(
      Schema.String.annotate(
        describe(
          "For the board's composer, one likely next message in the user's own words. Include for creative drafts, even one-line copy. Omit when finished or waiting for review.",
        ),
      ),
    ),
    canvas: Schema.optional(
      CanvasEdit.annotate(
        describe(
          "For a canvas request, send ops in one step before planning. Change only selected items or earlier additions; add notes or figures when requested. Bind arrows by id (including unselected targets and earlier additions) or {row, cut: shot id}. Set arrow motion (camera|subject|entrance) on add or style; style with motion:null to clear. Arrow/line bend is the sideways offset at the midpoint in canvas units; positive bends left from start to end. Repeating the same ops is safe; duplicate note text or an identical figure with the same id is skipped.",
        ),
      ),
    ),
  }),
  success: ResolveResult,
});

const SaveVariant = tool("save_variant", {
  description:
    "Save the media file as it is now as one version of an edit request, for the user to compare side by side and pick from on the board. " +
    "For a live composition save each take with compose first, and skip the MP4. revision is optional: without it, Cutfac uses the revision your last compose returned for this item and fails only if someone else edited the film in between; call compose again and remake the take then. " +
    "For file-based edits render each version over the same file name, " +
    "then save it with a few words on how it differs. Saving under a label already used replaces that version. Call resolve_feedback once, after the last.",
  parameters: Schema.Struct({
    item: Id,
    feedbackId: Schema.String,
    label: Schema.String.annotate(
      describe("how this version differs, in a few words, such as 'big bold captions'"),
    ),
    media: Schema.optional(
      Schema.String.annotate(
        describe("the media file name; defaults to the request's file, or the item's only one"),
      ),
    ),
    revision: Schema.optional(
      Schema.String.annotate(
        describe(
          "for a live composition, optional: the revision to save; defaults to the revision your last compose returned for this item",
        ),
      ),
    ),
  }),
  success: Schema.Struct({
    variant: Variant,
    saved: Schema.Finite.annotate(describe("versions of the request saved so far")),
    wanted: Schema.optional(Schema.Finite.annotate(describe("versions the user asked for"))),
  }),
});

export const EditsToolkit = Toolkit.make(ListOpenFeedback, ResolveFeedback, SaveVariant);

export const editsHandlers = EditsToolkit.toLayer(
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const mcpRun = yield* McpRun;
    const memory = yield* ComposeMemory;
    const run = yield* toolRunner;

    const itemAbs = (id: string) => ws.abs(`${ws.config.paths.items}/${id}`);

    const guard = (item: string, feedbackId: string) =>
      guardWrite(item, feedbackId).pipe(Effect.provideService(McpRun, mcpRun));

    return EditsToolkit.of({
      list_open_feedback: () =>
        run(
          Effect.gen(function* () {
            const open = yield* openFeedback();
            const details = yield* pointerDetailsForCall;

            const feedback = yield* Effect.forEach(open, (entry) =>
              Effect.gen(function* () {
                const absDir = yield* itemAbs(entry.item);

                const result = {
                  ...entry,
                  absDir,
                  ...(yield* details(entry.item, [entry.feedback])),
                };

                if (entry.feedback.canvas === undefined) return result;

                const item = yield* getItem(entry.item);
                const view = canvasSelection(yield* readPlanning(item), entry.feedback.canvas);

                return { ...result, canvas: view };
              }),
            );

            return { feedback };
          }),
        ),

      resolve_feedback: ({ item, feedbackId, resolution, suggestion, planning, canvas }) =>
        run(
          Effect.gen(function* () {
            yield* guard(item, feedbackId);

            const needed = yield* styleCheckNeeded(item, feedbackId);

            if (Option.isSome(needed)) return yield* new InvalidRequest({ message: needed.value });

            const resolved = yield* resolveEditWithCanvas(
              item,
              feedbackId,
              resolution,
              suggestion,
              planning,
              canvas,
              guard(item, feedbackId),
            );

            return {
              ok: true as const,
              ...(resolved.canvas !== undefined && { canvas: resolved.canvas }),
            };
          }),
        ),

      save_variant: ({ item, feedbackId, label, media, revision }) =>
        run(
          Effect.gen(function* () {
            yield* workOn(item);

            const expected = revision ?? Option.getOrUndefined(yield* memory.last(item));

            if (expected === undefined) {
              const target = yield* getItem(item);
              const f = yield* findFeedback(target, feedbackId);
              const film = Option.getOrUndefined(yield* liveComposition(target));
              const { live } = variantSave(target, f, media, film);

              if (live !== undefined) {
                yield* guard(item, feedbackId);

                return yield* new InvalidRequest({
                  message: "Call compose with the item id first, make the take, then save it.",
                });
              }
            }

            const { variant, saved, wanted } = yield* saveVariant(
              item,
              feedbackId,
              label,
              media,
              expected,
              guard(item, feedbackId),
            );

            return { variant, saved, wanted };
          }),
        ),
    });
  }),
);
