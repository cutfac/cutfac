import { Effect } from "effect";

import type { CanvasApplied, CanvasEdit } from "./canvasChange.ts";
import { applyAgentCanvas } from "./canvasEdit.ts";
import { chooseRevision } from "./compositionEdits.ts";
import { clearReview } from "./compositionReview.ts";
import { restoreComposition, withFilmLock } from "./compositionStore.ts";
import { acceptEdit, type EditRequested } from "./editAccept.ts";
import { restoreCode, restoreCodeFrom } from "./editCode.ts";
import { keptFile, itemRel, variantCodeDir } from "./editFiles.ts";
import { prepareMaterial } from "./editMaterial.ts";
import { snapshotAfter } from "./editSnapshots.ts";
import { hasVersions, markKept, pendingVariants, versionChoices } from "./editVariants.ts";
import { type CutfacError, InvalidRequest } from "./errors.ts";
import { recordMedia } from "./historyMedia.ts";
import { withItemLock } from "./itemLock.ts";
import {
  type Item,
  findFeedback,
  getItem,
  mutateItem,
  resolveFeedback,
  updateFeedback,
  withDecision,
} from "./items.ts";
import { isPlanning, type PlanningResult } from "./planningResult.ts";
import { planningResultFound, resolvePlanning, validatePlanning } from "./planningStore.ts";
import type { AgentPick, FeedbackInput } from "./schema.ts";
import { planningRequest } from "./storyboard.ts";
import { nowIso } from "./time.ts";
import { Workspace } from "./workspace.ts";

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

/** The user keeps the result. */
export const approveEdit = Effect.fn("edits.approveEdit")(function* (
  id: string,
  feedbackId: string,
) {
  const item = yield* snapshotAfter(id, feedbackId);

  if (pendingVariants(yield* findFeedback(item, feedbackId))) {
    return yield* new InvalidRequest({ message: "Pick one of the versions, or keep none" });
  }

  const now = yield* nowIso;

  return yield* mutateItem(id, (doc) =>
    updateFeedback(doc, id, feedbackId, (entry) => withDecision(entry, "approved", now)),
  );
});

/**
 * The user rolls the media, and the agent's code with it, back to how they were when the request was
 * made. A request's versions stay to switch to, until the item is done.
 */
export const restoreBefore = Effect.fn("edits.restoreBefore")(function* (
  id: string,
  feedbackId: string,
) {
  const ws = yield* Workspace;
  const item = yield* snapshotAfter(id, feedbackId);
  const f = yield* findFeedback(item, feedbackId);
  const before = f.context?.before;

  // Versions not picked from, or a pick undone, already left the media as it was.
  const asItWas = hasVersions(f) && f.decision !== "approved";

  if (f.context?.beforeRevision !== undefined) {
    if (!asItWas)
      yield* chooseRevision(
        item,
        f.context.beforeRevision,
        { cause: "restore", feedbackId },
        f.context.afterRevision ?? f.context.beforeRevision,
      );
  } else if (!asItWas) {
    if (f.media === undefined || before === undefined) {
      return yield* new InvalidRequest({ message: "This request has no saved before version" });
    }

    yield* ws.copy(`${item.dir}/${before}`, `${item.dir}/${f.media}`);
    yield* restoreComposition(item, f.media);
    yield* recordMedia(item, [{ media: f.media, file: before }], { cause: "restore", feedbackId });
  }

  if (f.context?.beforeRevision === undefined) yield* restoreCode(item, feedbackId);
  const now = yield* nowIso;

  const restored = mutateItem(id, (doc) =>
    updateFeedback(doc, id, feedbackId, (entry) => {
      if (entry.variants === undefined) return withDecision(entry, "restored", now);
      const { combined: _, part: _part, ...variants } = entry.variants;

      return withDecision({ ...entry, variants }, "restored", now);
    }),
  );

  return yield* f.context?.beforeRevision !== undefined && asItWas
    ? withFilmLock(item, clearReview(item, restored))
    : restored;
});

/**
 * The user keeps one of the versions: it becomes the request's result. The others stay, so the
 * user can switch to one, until the item is done.
 */
export const pickVariant = Effect.fn("edits.pickVariant")(function* (
  id: string,
  feedbackId: string,
  variantId: string,
) {
  const ws = yield* Workspace;
  const item = yield* snapshotAfter(id, feedbackId);
  const f = yield* findFeedback(item, feedbackId);

  if (!hasVersions(f)) {
    return yield* new InvalidRequest({
      message: `No versions to pick from on ${feedbackId}. ${versionChoices(f)}`,
    });
  }

  const chosen = f.variants.saved.find((v) => v.id === variantId);

  if (chosen === undefined) {
    return yield* new InvalidRequest({
      message: `No version ${variantId} on ${feedbackId}. ${versionChoices(f)}`,
    });
  }

  if (
    f.decision === "approved" &&
    f.variants.picked === chosen.label &&
    f.variants.combined === undefined
  )
    return item;

  const { media } = f.variants;

  if (chosen.revision !== undefined) {
    let master: string | undefined;

    if (chosen.file.endsWith(".mp4")) {
      const dest = keptFile(item, f.id, chosen.id, media);
      yield* ws.copy(`${item.dir}/${chosen.file}`, dest);
      master = itemRel(item, dest);
    }

    const { after, revision } = yield* chooseRevision(item, chosen.revision, {
      cause: "edit",
      feedbackId,
      variant: chosen.label,
      master,
    });

    return yield* markKept(item, feedbackId, chosen.label, after, revision);
  }

  const kept = keptFile(item, f.id, chosen.id, media);
  yield* ws.copy(`${item.dir}/${chosen.file}`, kept);
  yield* ws.copy(kept, `${item.dir}/${media}`);
  const file = itemRel(item, kept);
  yield* restoreCodeFrom(item, variantCodeDir(item, f.id, chosen.id));
  yield* restoreComposition(item, media);
  yield* recordMedia(item, [{ media, file, base: f.context?.before }], {
    cause: "edit",
    feedbackId,
    variant: chosen.label,
  });

  return yield* markKept(item, feedbackId, chosen.label, file);
});
