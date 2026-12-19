import { Schema } from "effect";

import { Outline, type Pitch, type CreativeRequest } from "../../../src/core/creative.ts";
import { planTitle, priorPlanning, type Planning } from "../../../src/core/planning.ts";
import type { Feedback } from "../api.ts";
import type { creativeEn } from "../i18n/creative-en.ts";

export { isPlanning } from "../../../src/core/planningResult.ts";

export type { CreativeRequest, Outline, Pitch };

export const validOutline = Schema.is(Outline);

export function newestPlanning(current: Planning | undefined, received: Planning) {
  return current &&
    current.created === received.created &&
    (current.revision ?? 0) > (received.revision ?? 0)
    ? current
    : received;
}

export function previousWork(entries: readonly Feedback[], planning?: Planning) {
  return (planning ?? priorPlanning("", entries)).versions.map((v) => ({
    id: v.feedbackId,
    index: v.index,
    kind: v.value.kind,
    title: planTitle(v.value),
    version: v.id,
    manual: v.manual === true,
    ...(v.parent !== undefined && { parent: v.parent }),
    ...(v.origin !== undefined && { origin: v.origin }),
  }));
}

type WorkRecord = ReturnType<typeof previousWork>[number];

export function historyLabel(
  record: WorkRecord,
  number: number,
  parent: number | undefined,
  t: typeof creativeEn,
) {
  const from = parent === undefined ? "" : ` ${t.fromVersion(t.version(parent))}`;

  if (record.origin === "film") return `${t.version(number)} · ${t.origins.film}`;

  const label =
    record.origin !== undefined
      ? t.origins[record.origin]
      : record.manual
        ? t.origins.edit
        : undefined;

  return label === undefined
    ? `${t.version(number)} · ${t[record.kind]}`
    : `${t.version(number)} · ${label}${from}`;
}

export function actionFor(
  context: CreativeRequest,
  kind: CreativeRequest["kind"],
  avoid: readonly string[] = [],
): CreativeRequest {
  if (kind === "ideas")
    return {
      kind,
      ...(context.seed && { seed: context.seed }),
      ...(context.parent && { parent: context.parent }),
      ...(context.base && { base: context.base }),
      avoid,
    };

  return { ...context, kind };
}

const makeVideo =
  /^(?:(?:(?:좋아(?:요)?|그래(?:요)?|네|응|오케이)[.! ,]*)?(?:(?:이대로|그대로|이걸로|이제|이 기획으로|이 콘티로)\s*)*(?:영상(?:을|으로)?\s*)?(?:(?:만들어|제작해|만들어\s*봐)\s*(?:줘|주세요|주셔요|줘요)|제작\s*시작(?:해\s*(?:줘|주세요))?)|(?:please\s+)?(?:make|produce|render|create) (?:the |this )?video(?: now)?(?: please)?)[.!\s]*$/i;

export function initialStage(text: string) {
  if (
    /^(?:무슨|어떤|뭘|뭐).*(?:만들지|만들까|할까)|아이디어(?:가|를| 좀)?\s*(?:추천|제안|찾|필요)|(?:brainstorm|suggest (?:some )?(?:video )?ideas|what (?:video )?should i (?:make|create))/i.test(
      text,
    )
  )
    return "ideas";

  return "auto";
}

export function chatAction(context: CreativeRequest, text: string): CreativeRequest {
  if (makeVideo.test(text) && (context.plan || context.outline || context.ideas?.length)) {
    return { ...context, kind: "produce" };
  }

  return { ...context, conversation: true };
}
