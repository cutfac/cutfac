import { Option, Schema } from "effect";

import { Scene } from "./compositionScene.ts";
import { Outline, Pitch, planningOnly, type CreativeRequest } from "./creative.ts";
import { slugify } from "./fileName.ts";
import { Concept, SketchShot, planningRequest, type StoryboardEdit } from "./storyboard.ts";
import { FrameProposal } from "./styleFrame.ts";

const directions = Schema.Struct({
  ideas: Schema.NonEmptyArray(Pitch),
  recommendation: Schema.optionalKey(
    Schema.Struct({
      number: Schema.Int.check(Schema.isGreaterThan(0)),
      reason: Schema.NonEmptyString,
    }),
  ),
});

const ShotChange = Schema.Struct({ number: Schema.Int, ...SketchShot.fields });

const Changes = Schema.Array(ShotChange).check(Schema.isMinLength(1));

export const PlanningResult = Schema.Union([
  directions,
  Schema.Struct({ outline: Outline }),
  Schema.Struct({
    concepts: Schema.Array(
      Schema.Struct({
        ...Concept.fields,
        shots: Schema.Array(SketchShot).check(Schema.isMinLength(1)),
      }),
    ).check(Schema.isMinLength(1)),
  }),
  Schema.Struct({ frames: Schema.NonEmptyArray(FrameProposal) }),
  Schema.Struct({ changes: Changes }),
  Schema.Struct({
    alternatives: Schema.Array(
      Schema.Struct({ title: Schema.optionalKey(Concept.fields.title), changes: Changes }),
    ).check(Schema.isMinLength(2), Schema.isMaxLength(4)),
  }),
]);

export type PlanningResult = typeof PlanningResult.Type;

export const PlanValue = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("ideas"), ...directions.fields }),
  Schema.Struct({ kind: Schema.Literal("outline"), outline: Outline }),
  Schema.Struct({ kind: Schema.Literal("board"), plan: Concept }),
]);

export type PlanValue = typeof PlanValue.Type;

export interface PlanningRequest {
  body: string;
  creative?: CreativeRequest | undefined;
  storyboard?: StoryboardEdit | undefined;
}

export function isPlanning(entry: PlanningRequest) {
  return (
    entry.storyboard !== undefined || planningRequest(entry.body) || planningOnly(entry.creative)
  );
}

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(PlanningResult));

const trailingPlan = /```(?:creative|json|storyboard)\s*\n([\s\S]*?)\n```\s*$/;

export function planningResult(text: string) {
  const block = trailingPlan.exec(text.trim());

  return decode(block?.[1] ?? text);
}

export function planComment(text: string) {
  const trimmed = text.trim();

  if (Option.isNone(planningResult(trimmed))) return trimmed;
  const block = trailingPlan.exec(trimmed);

  return block !== null ? trimmed.slice(0, block.index).trim() : "";
}

type ShotChange = typeof ShotChange.Type;

function revise(
  edit: StoryboardEdit,
  changes: readonly ShotChange[],
  alternative: boolean,
): Option.Option<Concept> {
  const patch = new Map(changes.map(({ number, ...shot }) => [number, shot]));

  if (
    changes.length !== edit.selected.length ||
    !edit.selected.every((n) => patch.has(n)) ||
    changes.some(({ id, number }) => id !== undefined && id !== edit.plan.shots[number - 1]?.id)
  )
    return Option.none();

  const shots = edit.plan.shots.map((before, i) => {
    const next = patch.get(i + 1);

    if (next === undefined) return before;
    const { id: _, figures = before.figures, ...content } = next;

    const redrawn =
      alternative &&
      (content.visual !== before.visual ||
        content.sketch !== before.sketch ||
        content.drawing !== before.drawing);

    return {
      ...content,
      ...(before.id !== undefined && { id: before.id }),
      ...(figures !== undefined && { figures }),
      ...(!redrawn && before.frame && { frame: before.frame }),
    };
  });

  return Option.some({ ...edit.plan, shots });
}

export function plansFrom(entry: PlanningRequest, result: PlanningResult): readonly PlanValue[] {
  const request = entry.creative;

  if (entry.storyboard !== undefined) {
    const edit = entry.storyboard;

    if (edit.styleFrames === true) return [];

    if (
      edit.variants !== undefined &&
      (!("alternatives" in result) || result.alternatives.length !== edit.variants)
    )
      return [];

    const alternative = "alternatives" in result;

    const revisions = alternative
      ? result.alternatives.map((option, i) => ({
          title: option.title ?? `${edit.plan.title} · ${i + 1}`,
          changes: option.changes,
        }))
      : "changes" in result
        ? [{ title: edit.plan.title, changes: result.changes }]
        : undefined;

    if (revisions === undefined) return [];

    return Option.match(
      Option.all(revisions.map(({ changes }) => revise(edit, changes, alternative))),
      {
        onNone: () => [],
        onSome: (plans) =>
          plans.map((plan, i) => ({
            kind: "board" as const,
            plan: { ...plan, title: revisions[i]?.title ?? edit.plan.title },
          })),
      },
    );
  }

  if (planningRequest(entry.body))
    return "concepts" in result ? result.concepts.map((plan) => ({ kind: "board", plan })) : [];

  if (request === undefined || request.kind === "produce") return [];
  const flexible = request.kind === "auto" || request.conversation === true;

  if ("ideas" in result && (flexible || request.kind === "ideas"))
    return [
      {
        kind: "ideas",
        ideas: result.ideas,
        ...(result.recommendation &&
          result.recommendation.number <= result.ideas.length && {
            recommendation: result.recommendation,
          }),
      },
    ];

  if ("outline" in result && (flexible || request.kind === "outline"))
    return [{ kind: "outline", outline: result.outline }];

  if ("concepts" in result && (flexible || request.kind === "board"))
    return result.concepts.map((plan) => ({ kind: "board", plan }));

  return [];
}

export function replyPlans(entry: PlanningRequest, text: string): readonly PlanValue[] {
  if (entry.creative === undefined && !isPlanning(entry)) return [];

  return Option.match(planningResult(text), {
    onSome: (result) => plansFrom(entry, result),
    onNone: () => [],
  });
}

const isSceneId = Schema.is(Scene.fields.id);

export function identifyShots(plan: Concept, version: string, prior?: Concept): Concept {
  const prefix = slugify(version);
  const used = new Set<string>();
  const reserved = new Set(plan.shots.map((shot) => shot.id));

  const shots = plan.shots.map((shot, i) => {
    const existing =
      shot.id ?? (prior?.shots.length === plan.shots.length ? prior.shots[i]?.id : undefined);

    let id = existing;

    if (!isSceneId(id) || used.has(id) || (shot.id === undefined && reserved.has(id))) {
      let n = i + 1;

      do id = `${prefix}-${n++}`;
      while (used.has(id) || reserved.has(id));
    }

    used.add(id);

    return { ...shot, id };
  });

  return { ...plan, shots };
}
