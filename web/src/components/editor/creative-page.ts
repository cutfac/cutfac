import { Option } from "effect";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { planningOnly, type CreativeRequest } from "../../../../src/core/creative.ts";
import {
  creativeFor,
  latestVersion,
  planContext,
  priorPlanning,
  type Planning,
  type PlanDraft,
  type PlanVersion,
} from "../../../../src/core/planning.ts";
import { canvasOf, type PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import type { ItemDetail } from "../../api.ts";
import {
  clearEditorLanding,
  keepEditorLanding,
  keepsEditorLanding,
  takeBlankCanvasDraft,
} from "../../lib/blank-canvas-draft.ts";
import { clearBlankCanvasStart, startsOnBlankCanvas } from "../../lib/editor-fields.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { notePlanningBook } from "../../lib/planning-timing.ts";
import { asksUser } from "../../lib/requests.ts";
import { liveFor, runView, type LiveRun } from "../../lib/run.ts";
import {
  compareShots,
  type Concept,
  type StoryPick,
  type StoryboardEdit,
} from "../../lib/storyboard.ts";
import { pageFeedback } from "./canvas-data.ts";
import { sameShownBoard } from "./planning-selection.ts";

export const BLANK_CANVAS_KEY = "blank";

export const BLANK_CANVAS_PICK: StoryPick = { id: BLANK_CANVAS_KEY, index: 0 };

const blankPlan: Concept = { title: "", why: "", shots: [] };

/** Whether a blank canvas selection is still the canvas and geometry the page showed. */
export function sameBlankSelection(
  shown: PlanningCanvas,
  shownBook: Planning,
  book: Planning,
  selected?: readonly string[],
) {
  const current = canvasOf(book);
  const ids = selected ?? shown.items.map((item) => item.id);
  const before = new Map(shown.items.map((item) => [item.id, item]));
  const after = new Map(current.items.map((item) => [item.id, item]));

  if (!selected && before.size !== after.size) return false;

  for (const id of ids) {
    const a = before.get(id);
    const b = after.get(id);

    if (!a || !b || ((a.rev ?? 0) >= 0 && (a.rev ?? 0) !== (b.rev ?? 0))) return false;
  }

  return sameShownBoard(
    { key: BLANK_CANVAS_KEY, plan: blankPlan, book: shownBook },
    ids,
    shown,
    book,
    false,
  );
}

export interface CompareState {
  readonly kind: "mine" | "agent";
  readonly plan: Concept;
  readonly changed: readonly string[];
}

export interface CompareInput {
  readonly book: Pick<Planning, "versions">;
  readonly version: PlanVersion | undefined;
  readonly edit: StoryboardEdit | undefined;
  readonly local: Concept | undefined;
  readonly saved: PlanDraft | undefined;
  readonly base: Concept;
  readonly plan: Concept;
  readonly updated: boolean;
}

/** The state before the most recent change to the shown plan: the user's edit or the agent's. */
export function compareBase({
  book,
  version,
  edit,
  local,
  saved,
  base,
  plan,
  updated,
}: CompareInput): CompareState | undefined {
  if (local !== undefined || saved?.value.kind === "board") {
    const draft = comparing("mine", base, plan);

    if (draft !== undefined) return draft;
  }

  const parent =
    version?.parent === undefined
      ? undefined
      : book.versions.find((entry) => entry.id === version.parent);

  if (
    version !== undefined &&
    version.manual === true &&
    version.origin !== "film" &&
    version.value.kind === "board" &&
    parent?.value.kind === "board"
  )
    return comparing("mine", parent.value.plan, plan);

  if (updated && edit && version?.manual !== true) return comparing("agent", edit.plan, plan);

  return undefined;
}

export function compareView(raw: boolean, compare: CompareState | undefined) {
  return { comparing: raw && compare !== undefined, cancel: raw && compare === undefined };
}

/** The plan the canvas shows: the compare view's before plan while comparing, else the current plan. */
export function shownPlan(
  page: Pick<BoardPage, "kind" | "plan" | "compare">,
  rawComparing: boolean,
): Concept;
export function shownPlan(
  page: Pick<CreativePage, "kind">,
  rawComparing: boolean,
): Concept | undefined;
export function shownPlan(
  page: { readonly kind: CreativePage["kind"] } & Partial<Pick<BoardPage, "plan" | "compare">>,
  rawComparing: boolean,
): Concept | undefined {
  if (page.kind !== "board" || page.plan === undefined) return undefined;

  const view = compareView(rawComparing, page.compare);

  return view.comparing && page.compare !== undefined ? page.compare.plan : page.plan;
}

function comparing(
  kind: CompareState["kind"],
  before: Concept,
  after: Concept,
): CompareState | undefined {
  const changed = changedShots(before, after);

  return changed.length === 0 ? undefined : { kind, plan: before, changed };
}

function changedShots(before: Concept, after: Concept): string[] {
  const ids = new Set<string>();

  for (const row of compareShots(before.shots, after.shots)) {
    if (!row.changed) continue;

    if (row.left?.shot.id !== undefined) ids.add(row.left.shot.id);

    if (row.right?.shot.id !== undefined) ids.add(row.right.shot.id);
  }

  return [...ids];
}

export interface StoryPageLocks {
  readonly editing: boolean;
  readonly history: boolean;
  readonly preview: boolean;
  readonly merging: boolean;
}

/**
 * Whether an editor lock takes the stage, closing the planning page so its banner shows. A canvas
 * in its own window stays open.
 */
export const storyPageBlocked = ({ editing, history, preview, merging }: StoryPageLocks): boolean =>
  editing || history || preview || merging;

export function useStoryPage(item: ItemDetail | undefined, run: LiveRun) {
  const session = useEditorSession();
  const [pick, setPick] = useSessionField("storyPick");
  const [drafts] = useSessionField("storyDrafts");
  const [outlines] = useSessionField("outlineDrafts");
  const [draftTokens] = useSessionField("draftTokens");

  const restoringDraft = useSyncExternalStore(
    session.subscribe,
    () => session.firstDraft !== undefined,
  );

  const blankStart = item !== undefined && pick === undefined && startsOnBlankCanvas(item.id);

  const blankPick = pick?.id === BLANK_CANVAS_KEY || pick?.back?.id === BLANK_CANVAS_KEY;

  useEffect(() => {
    if (!blankStart || item === undefined) return;
    clearBlankCanvasStart(item.id);
    setPick(BLANK_CANVAS_PICK);
    takeBlankCanvasDraft(item.id, session);
  }, [blankStart, item, session, setPick]);

  useEffect(() => {
    if (item === undefined) return;

    if (blankPick) clearEditorLanding(item);
    else if (restoringDraft) keepEditorLanding(item);
  }, [blankPick, item, restoringDraft]);

  const book = useMemo(
    () =>
      item?.planning ??
      (item ? priorPlanning(item.doc.created ?? "", item.doc.feedback) : undefined),
    [item],
  );

  if (item && book) notePlanningBook(item.id, book);

  if (!item || !book || item.planningError || pick === null) return;

  const explicitBlank = blankPick || blankStart;

  const { pick: activePick, last } = pageFeedback(
    item.doc.feedback,
    explicitBlank ? undefined : pick,
    book.versions,
  );

  const current = book.versions.find((v) => v.id === book.current);

  const chosen = activePick?.version
    ? book.versions.find((v) => v.id === activePick.version)
    : undefined;

  const resume =
    !activePick && last && book.versions.some((v) => v.feedbackId === last.id)
      ? current
      : undefined;

  const entryId = activePick?.id ?? resume?.feedbackId ?? last?.id;
  const entry = item.doc.feedback.find((f) => f.id === entryId);

  const blank = () => {
    if (book.versions.length) return;
    // Canvas-only requests don't lead a versioned page, but still own the blank canvas's run.
    const latest = item.doc.feedback.at(-1);
    const feedback = latest?.canvas ? latest : entry;

    if (
      !explicitBlank &&
      (item.media.length ||
        (item.hasComposition &&
          pick === undefined &&
          !feedback?.canvas &&
          !canvasOf(book).items.length) ||
        restoringDraft ||
        keepsEditorLanding(item) ||
        (item.doc.feedback.length && !feedback?.canvas))
    )
      return;

    const state = feedback
      ? runView(feedback.run, liveFor(run, feedback), item.running)
      : undefined;

    const creative: CreativeRequest = { kind: "board" };

    return {
      kind: "blank" as const,
      feedback,
      key: BLANK_CANVAS_KEY,
      version: undefined,
      saved: undefined,
      book,
      parent: undefined,
      approval: state ? state.approvals.length > 0 : false,
      question: feedback !== undefined && state !== undefined && asksUser(item, feedback, state),
      pending: !!feedback?.waiting || !!state?.running,
      queued: feedback?.status === "open" && !feedback.waiting && !feedback.run && !state?.running,
      creative,
    };
  };

  if (!entry) return blank();
  const index = activePick?.index ?? resume?.index ?? 0;
  const result = Option.getOrUndefined(latestVersion(book, entry.id, index));
  const version = chosen ?? resume ?? result;
  const work = version?.value;
  const edit = entry.storyboard;
  const state = runView(entry.run, liveFor(run, entry), item.running);
  const key = version?.id ?? `${entry.id}/${index}/source`;
  const saved = book.drafts.find((d) => d.base === key);
  const parentId = version?.parent ?? edit?.base ?? entry.creative?.base;
  const parent = book.versions.find((v) => v.id === parentId);

  const info = {
    feedback: entry,
    key,
    version,
    saved,
    book,
    parent,
    approval: state.approvals.length > 0,
    question: !work && asksUser(item, entry, state),
    pending: !!entry.waiting || state.running,
    queued: entry.status === "open" && !entry.waiting && !entry.run && !state.running && !work,
  };

  const selectedIds =
    saved?.value.kind === "ideas" && !draftTokens.has(key)
      ? saved.value.selected
      : activePick?.selected;

  const origin = version ?? (edit ? parent : undefined);

  const context = origin
    ? Option.getOrUndefined(creativeFor(origin, item.doc.feedback, selectedIds))
    : undefined;

  if (work?.kind === "ideas" && context) {
    return {
      ...info,
      kind: "ideas" as const,
      ideas: work.ideas,
      recommendation: work.recommendation,
      selected: context.ideas ?? [],
      creative: context,
    };
  }

  if (work?.kind === "outline") {
    const local = outlines.get(key);
    const outline = local ?? (saved?.value.kind === "outline" ? saved.value.outline : work.outline);
    const creative: CreativeRequest = { ...context, kind: "outline", outline };

    return { ...info, kind: "outline" as const, outline, creative };
  }

  const base = work?.kind === "board" ? work.plan : edit?.plan;

  if (base) {
    const local = drafts.get(key);
    const plan = local ?? (saved?.value.kind === "board" ? saved.value.plan : base);
    const updated = !!work && !!edit;

    const compare = compareBase({
      book,
      version,
      edit,
      local,
      saved,
      base,
      plan,
      updated,
    });

    const creative: CreativeRequest = {
      ...(context ?? planContext(item.doc.feedback, entry)),
      kind: "board",
      plan,
    };

    return {
      ...info,
      kind: "board" as const,
      base,
      plan,
      edit,
      updated,
      compare,
      creative,
    };
  }

  if (entry.creative && planningOnly(entry.creative))
    return { ...info, kind: "waiting" as const, creative: entry.creative };

  if (!work) return blank();
}

export type CreativePage = NonNullable<ReturnType<typeof useStoryPage>>;

export type BoardPage = Extract<CreativePage, { kind: "board" }>;

export type BlankPage = Extract<CreativePage, { kind: "blank" }>;
