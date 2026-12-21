import { Effect } from "effect";

import type { CanvasApplied, CanvasEdit } from "./canvasChange.ts";
import { applyAgentCanvas } from "./canvasEdit.ts";
import { acceptEdit, type EditRequested } from "./editAccept.ts";
import { prepareMaterial } from "./editMaterial.ts";
import { snapshotAfter } from "./editSnapshots.ts";
import { type CutfacError, InvalidRequest } from "./errors.ts";
import { withItemLock } from "./itemLock.ts";
import { type Item, findFeedback, getItem, resolveFeedback } from "./items.ts";
import { isPlanning, type PlanningResult } from "./planningResult.ts";
import { planningResultFound, resolvePlanning, validatePlanning } from "./planningStore.ts";
import type { AgentPick, FeedbackInput } from "./schema.ts";
import { planningRequest } from "./storyboard.ts";
import type { Workspace } from "./workspace.ts";

export { approveEdit, pickVariant, restoreBefore, type SeenTake } from "./editDecisions.ts";

/** Record an edit request and wait for its material files. */
export const requestEdit = Effect.fn("edits.requestEdit")(function* (
  id: string,
  input: FeedbackInput,
  waiting?: AgentPick,
) {
  const accepted = yield* acceptEdit(id, input, waiting);
  const material = yield* prepareMaterial(id, accepted.feedback.id, accepted.live);
  const item = yield* getItem(id);

  return {
    item,
    feedback: yield* findFeedback(item, accepted.feedback.id),
    warnings: [...accepted.warnings, ...material],
  } satisfies EditRequested;
});

export interface ResolvedEdit {
  readonly item: Item;
  readonly canvas?: CanvasApplied;
}

/** Resolve a request, apply any canvas change first, and return the saved item with its summary. */
export const resolveEditWithCanvas = Effect.fn("edits.resolveEditWithCanvas")(function* (
  id: string,
  feedbackId: string,
  resolution: string,
  suggestion?: string,
  planning?: PlanningResult,
  canvas?: CanvasEdit,
  before?: Effect.Effect<void, CutfacError, Workspace>,
) {
  if (before !== undefined) yield* before;
  const item = yield* getItem(id);
  const entry = yield* findFeedback(item, feedbackId);

  if (canvas !== undefined && entry.canvas === undefined)
    return yield* new InvalidRequest({
      message: "This request is not about the canvas; leave out canvas.",
    });

  const canvasOnly =
    entry.canvas !== undefined &&
    (entry.storyboard !== undefined ||
      (!planningRequest(entry.body) &&
        (entry.creative === undefined || entry.creative.conversation === true)));

  if (
    isPlanning(entry) &&
    !canvasOnly &&
    !(yield* planningResultFound(item, feedbackId, resolution, planning))
  )
    return yield* new InvalidRequest({
      message:
        "Include the planning result in resolve_feedback.planning. Use ideas, outline, concepts, changes, or frames as requested.",
    });

  const resolvesPlanning =
    isPlanning(entry) || entry.creative?.kind === "auto" || planning !== undefined;

  const checked = resolvesPlanning
    ? yield* validatePlanning(id, feedbackId, resolution, planning)
    : undefined;

  const change =
    canvas === undefined || entry.canvas === undefined
      ? undefined
      : { request: entry.canvas, edit: canvas };

  return yield* withItemLock(
    "composition",
    { id },
    Effect.gen(function* () {
      if (before !== undefined) yield* before;

      if (resolvesPlanning) {
        const planned = yield* resolvePlanning(
          id,
          feedbackId,
          resolution,
          planning,
          checked,
          change,
        );

        if (planned.found) {
          const resolved = yield* resolveFeedback(id, feedbackId, resolution, suggestion);

          return {
            item: resolved,
            ...(planned.canvas !== undefined && { canvas: planned.canvas }),
          };
        }
      }

      const applied =
        change === undefined
          ? undefined
          : yield* applyAgentCanvas(id, feedbackId, change.request, change.edit);

      yield* snapshotAfter(id, feedbackId, true);

      const resolved = yield* resolveFeedback(id, feedbackId, resolution, suggestion);

      return { item: resolved, ...(applied !== undefined && { canvas: applied }) };
    }),
  );
});

/** Resolve a request and keep the result for comparison. Used by agents (MCP) and the runner. */
export const resolveEdit = Effect.fn("edits.resolveEdit")(function* (
  id: string,
  feedbackId: string,
  resolution: string,
  suggestion?: string,
  planning?: PlanningResult,
  canvas?: CanvasEdit,
) {
  const resolved = yield* resolveEditWithCanvas(
    id,
    feedbackId,
    resolution,
    suggestion,
    planning,
    canvas,
  );

  return resolved.item;
});
