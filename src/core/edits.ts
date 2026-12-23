import { Effect } from "effect";

import type { CanvasApplied, CanvasEdit } from "./canvasChange.ts";
import { applyAgentCanvas } from "./canvasEdit.ts";
import { withFilmLock } from "./compositionStore.ts";
import { acceptEdit, type EditRequested } from "./editAccept.ts";
import { prepareMaterial } from "./editMaterial.ts";
import { snapshotAfterInLock } from "./editSnapshots.ts";
import { isWaiting } from "./editWaiting.ts";
import { Conflict, type CutfacError, InvalidRequest } from "./errors.ts";
import { type IfMatch, ownerOf } from "./itemRevision.ts";
import { type Item, findFeedback, getItem, mutateItem, resolveFeedback } from "./items.ts";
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

/** The planning result and canvas change a resolution saves, checked before anything is saved. */
const prepareResolution = Effect.fnUntraced(function* (
  item: Item,
  feedbackId: string,
  resolution: string,
  planning: PlanningResult | undefined,
  canvas: CanvasEdit | undefined,
) {
  const { id } = item;
  const entry = yield* findFeedback(item, feedbackId);

  if (canvas !== undefined && entry.canvas === undefined)
    return yield* new InvalidRequest({
      message: "This request is not about the canvas; leave out canvas.",
    });

  const canvasOnly =
    entry.canvas !== undefined &&
    entry.storyboard?.variants === undefined &&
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

  return { planning, checked, change, resolvesPlanning };
});

type Prepared = Effect.Success<ReturnType<typeof prepareResolution>>;

/** Save what `prepared` holds and resolve the request. The caller holds the item's film lock. */
const finishInLock = Effect.fnUntraced(
  function* (
    id: string,
    feedbackId: string,
    resolution: string,
    suggestion: string | undefined,
    prepared: Prepared,
  ) {
    const { planning, checked, change } = prepared;

    if (prepared.resolvesPlanning) {
      const planned = yield* resolvePlanning(id, feedbackId, resolution, planning, checked, change);

      if (planned.found) {
        const resolved = yield* resolveFeedback(id, feedbackId, resolution, suggestion);

        return {
          item: resolved,
          ...(planned.canvas !== undefined && { canvas: planned.canvas }),
        } satisfies ResolvedEdit;
      }
    }

    const applied =
      change === undefined
        ? undefined
        : yield* applyAgentCanvas(id, feedbackId, change.request, change.edit);

    yield* snapshotAfterInLock(id, feedbackId);

    const resolved = yield* resolveFeedback(id, feedbackId, resolution, suggestion);

    return {
      item: resolved,
      ...(applied !== undefined && { canvas: applied }),
    } satisfies ResolvedEdit;
  },
  Effect.catchTag("StaleRevision", () =>
    Effect.fail(
      new Conflict({
        message: "The video changed during resolution. Check the saved result before continuing.",
      }),
    ),
  ),
);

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

  const prepared = yield* prepareResolution(
    yield* getItem(id),
    feedbackId,
    resolution,
    planning,
    canvas,
  );

  return yield* withFilmLock(
    { id },
    Effect.andThen(
      before ?? Effect.void,
      finishInLock(id, feedbackId, resolution, suggestion, prepared),
    ),
  );
});

/** Only waiting requests can be reworded or cancelled. They close in a single item write. */
export const resolveAsIs = Effect.fn("edits.resolveAsIs")(
  function* (id: string, feedbackId: string, resolution: string, ifMatch?: IfMatch) {
    const item = yield* mutateItem(id, (doc) => Effect.succeed(doc), undefined, ifMatch);
    const entry = yield* findFeedback(item, feedbackId);

    if (entry.status !== "open" || entry.decision !== undefined) return item;
    const prepared = yield* prepareResolution(item, feedbackId, resolution, undefined, undefined);

    if (isWaiting(entry))
      return yield* resolveFeedback(id, feedbackId, resolution, undefined, {
        ifMatch: { owner: ownerOf(item), item: item.revision },
      });

    return (yield* finishInLock(id, feedbackId, resolution, undefined, prepared)).item;
  },
  (effect, id) => withFilmLock({ id }, effect),
);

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
