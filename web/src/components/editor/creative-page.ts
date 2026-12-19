import { Option } from "effect";
import { useMemo } from "react";

import { planningOnly, type CreativeRequest } from "../../../../src/core/creative.ts";
import {
  creativeFor,
  latestVersion,
  planContext,
  priorPlanning,
} from "../../../../src/core/planning.ts";
import type { ItemDetail } from "../../api.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { asksUser } from "../../lib/requests.ts";
import { liveFor, runView, type LiveRun } from "../../lib/run.ts";
import { pageFeedback } from "./canvas-data.ts";

export interface StoryPageLocks {
  readonly editing: boolean;
  readonly history: boolean;
  readonly preview: boolean;
  readonly merging: boolean;
}

/** Whether an editor lock takes the stage, closing the planning page so its banner shows. */
export const storyPageBlocked = ({ editing, history, preview, merging }: StoryPageLocks): boolean =>
  editing || history || preview || merging;

export function useStoryPage(item: ItemDetail | undefined, run: LiveRun, blocked: boolean) {
  const [pick] = useSessionField("storyPick");
  const [drafts] = useSessionField("storyDrafts");
  const [outlines] = useSessionField("outlineDrafts");
  const [draftTokens] = useSessionField("draftTokens");

  const book = useMemo(
    () =>
      item?.planning ??
      (item ? priorPlanning(item.doc.created ?? "", item.doc.feedback) : undefined),
    [item],
  );

  if (!item || !book || item.planningError || blocked || pick === null) return;
  const { pick: activePick, last } = pageFeedback(item.doc.feedback, pick, book.versions);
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

  if (!entry) return;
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
      updated: !!work && !!edit,
      creative,
    };
  }

  if (entry.creative && planningOnly(entry.creative))
    return { ...info, kind: "waiting" as const, creative: entry.creative };
}

export type CreativePage = NonNullable<ReturnType<typeof useStoryPage>>;

export type BoardPage = Extract<CreativePage, { kind: "board" }>;
