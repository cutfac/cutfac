import { Option } from "effect";
import { useMemo } from "react";

import { planningOnly } from "../../../../src/core/creative.ts";
import type { ItemDetail } from "../../api.ts";
import { contextOf, creativeWork, type CreativeRequest } from "../../lib/creative.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { liveFor, runView, type LiveRun } from "../../lib/run.ts";

export function useStoryPage(item: ItemDetail | undefined, run: LiveRun, blocked: boolean) {
  const [pick] = useSessionField("storyPick");
  const [drafts] = useSessionField("storyDrafts");
  const [outlines] = useSessionField("outlineDrafts");
  const entry = pick ? item?.doc.feedback.find((f) => f.id === pick.id) : item?.doc.feedback.at(-1);
  const index = pick?.index ?? 0;
  const edit = entry?.storyboard;
  const state = entry && runView(entry.run, liveFor(run, entry), !!item?.running);

  const reply =
    state && Option.contains(state.status, "done") ? Option.getOrUndefined(state.reply) : undefined;

  const work = useMemo(
    () => (reply && entry ? Option.getOrUndefined(creativeWork(entry, reply)) : undefined),
    [entry, reply],
  );

  if (!item || !entry || blocked || pick === null) return;

  const key = `${entry.id}/${index}/${work ? "result" : "source"}`;

  const info = {
    feedback: entry,
    key,
    pending: !!entry.waiting || !!state?.running,
    queued: !entry.waiting && !entry.run && !state?.running && !work,
  };

  const context = contextOf(item.doc.feedback, entry);

  if (work?.kind === "ideas") {
    const selected = work.ideas.filter((_, i) => pick?.selected?.includes(i));

    const creative: CreativeRequest = {
      parent: entry.id,
      seed: context.seed,
      kind: selected.length ? "outline" : "ideas",
      ...(selected.length ? { ideas: selected } : { options: work.ideas }),
    };

    return { ...info, kind: "ideas" as const, ideas: work.ideas, selected, creative };
  }

  if (work?.kind === "outline") {
    const outline = outlines.get(key) ?? work.outline;
    const creative: CreativeRequest = { ...context, kind: "outline", outline };

    return { ...info, kind: "outline" as const, outline, creative };
  }

  const base = (work?.kind === "board" ? work.plans[index] : undefined) ?? edit?.plan;

  if (base) {
    const plan = drafts.get(key) ?? base;
    const creative: CreativeRequest = { ...context, kind: "board", plan };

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
