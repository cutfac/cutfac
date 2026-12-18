import { Option, Schema } from "effect";

import { Scene } from "./compositionScene.ts";
import { Outline, Pitch, planningOnly, type CreativeRequest } from "./creative.ts";
import { slugify } from "./fileName.ts";
import { Concept, Shot, planningRequest, type StoryboardEdit } from "./storyboard.ts";

export const PlanningResult = Schema.Union([
  Schema.Struct({ ideas: Schema.NonEmptyArray(Pitch) }),
  Schema.Struct({ outline: Outline }),
  Schema.Struct({ concepts: Schema.NonEmptyArray(Concept) }),
  Schema.Struct({
    changes: Schema.NonEmptyArray(Schema.Struct({ number: Schema.Int, ...Shot.fields })),
  }),
]);

export type PlanningResult = typeof PlanningResult.Type;

export const PlanValue = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("ideas"), ideas: Schema.NonEmptyArray(Pitch) }),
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

export function planningResult(text: string) {
  const block = /```(?:creative|json|storyboard)\s*\n([\s\S]*?)\n```\s*$/.exec(text.trim());

  return decode(block?.[1] ?? text);
}

function revise(
  edit: StoryboardEdit,
  changes: Extract<PlanningResult, { changes: unknown }>["changes"],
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
    const { id: _, ...content } = next;

    return before.id !== undefined ? { ...content, id: before.id } : content;
  });

  return Option.some({ ...edit.plan, shots });
}

export function plansFrom(entry: PlanningRequest, result: PlanningResult): readonly PlanValue[] {
  const request = entry.creative;

  if (entry.storyboard !== undefined) {
    if (!("changes" in result)) return [];

    return Option.toArray(
      Option.map(revise(entry.storyboard, result.changes), (plan) => ({
        kind: "board" as const,
        plan,
      })),
    );
  }

  if (planningRequest(entry.body))
    return "concepts" in result ? result.concepts.map((plan) => ({ kind: "board", plan })) : [];

  if (request === undefined || request.kind === "produce") return [];
  const flexible = request.kind === "auto" || request.conversation === true;

  if ("ideas" in result && (flexible || request.kind === "ideas"))
    return [{ kind: "ideas", ideas: result.ideas }];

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
