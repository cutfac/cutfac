import { Option, Schema } from "effect";

import { Outline, Pitch, planningOnly, type CreativeRequest } from "../../../src/core/creative.ts";
import { planningRequest } from "../../../src/core/storyboard.ts";
import type { Feedback } from "../api.ts";
import { storyboard, type Concept } from "./storyboard.ts";

export type { CreativeRequest, Outline, Pitch };

export type CreativeWork =
  | { kind: "ideas"; ideas: readonly Pitch[] }
  | { kind: "outline"; outline: Outline }
  | { kind: "board"; plans: readonly Concept[] };

export const validOutline = Schema.is(Outline);

const read = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ ideas: Schema.NonEmptyArray(Pitch) }),
      Schema.Struct({ outline: Outline }),
    ]),
  ),
);

type Request = Pick<Feedback, "body" | "storyboard" | "creative">;

export function creativeWork(entry: Request, text: string): Option.Option<CreativeWork> {
  const request = entry.creative;

  if (entry.storyboard || planningRequest(entry.body)) {
    return Option.map(storyboard(text, entry.storyboard), (plans) => ({ kind: "board", plans }));
  }

  if (!request || request.kind === "produce") return Option.none();
  const match = /```(?:creative|json|storyboard)\s*\n([\s\S]*?)\n```\s*$/.exec(text.trim());
  const body = match?.[1] ?? text;
  const flexible = request.kind === "auto" || request.conversation === true;
  const parsed = read(body);

  if (Option.isSome(parsed)) {
    const result = parsed.value;

    if ("ideas" in result && (request.kind === "ideas" || flexible))
      return Option.some({ kind: "ideas", ideas: result.ideas });

    if ("outline" in result && (request.kind === "outline" || flexible))
      return Option.some({ kind: "outline", outline: result.outline });
  }

  return request.kind === "board" || flexible
    ? Option.map(storyboard(body), (plans) => ({ kind: "board", plans }))
    : Option.none();
}

export function isPlanning(entry: Request) {
  return !!entry.storyboard || planningRequest(entry.body) || planningOnly(entry.creative);
}

export function workTitles(work: CreativeWork) {
  switch (work.kind) {
    case "ideas":
      return [work.ideas.map((idea) => idea.title).join(" · ")];
    case "outline":
      return [work.outline.title];
    case "board":
      return work.plans.map((plan) => plan.title);
  }
}

export function previousWork(entries: readonly Feedback[]) {
  return entries.flatMap((entry) => {
    if (entry.run?.status !== "done" || !entry.run.reply) return [];
    const work = creativeWork(entry, entry.run.reply);

    if (Option.isNone(work)) return [];
    const result = work.value;

    const titles = workTitles(result);

    return titles.map((title, index) => ({ id: entry.id, index, kind: result.kind, title }));
  });
}

export function contextOf(entries: readonly Feedback[], entry: Feedback) {
  let source = entry;
  const seen = new Set<string>();

  while (source.storyboard?.parent && !seen.has(source.id)) {
    seen.add(source.id);
    const previous = entries.find((f) => f.id === source.storyboard?.parent);

    if (!previous) break;
    source = previous;
  }

  const { seed, ideas, outline } = source.creative ?? {};

  return {
    parent: entry.id,
    seed: seed ?? source.body,
    ...(ideas && { ideas }),
    ...(outline && { outline }),
  };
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
      avoid,
    };

  return { ...context, kind };
}

const makeVideo =
  /^(?:(?:좋아[.! ,]*)?(?:이대로|그대로|이걸로|이제)?\s*(?:영상(?:을|으로)?\s*)?(?:만들어\s*줘|제작해\s*줘|제작\s*시작)|(?:please\s+)?(?:make|produce|render) (?:the |this )?video(?: now)?)[.!\s]*$/i;

export function chatAction(context: CreativeRequest, text: string): CreativeRequest {
  if (makeVideo.test(text) && (context.plan || context.outline || context.ideas?.length)) {
    return { ...context, kind: "produce" };
  }

  return { ...context, conversation: true };
}
