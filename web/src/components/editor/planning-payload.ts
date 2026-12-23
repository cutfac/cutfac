import { Option } from "effect";

import type { PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import type { StorySelection } from "../../lib/story-machine.ts";
import {
  followShots,
  type Concept,
  type StoryTarget,
  type StoryboardEdit,
} from "../../lib/storyboard.ts";
import { filterCanvasIds, type Payload } from "./canvas-data.ts";
import type { BoardPage } from "./creative-page.ts";

type SelectionPayload =
  | { readonly kind: "empty" }
  | { readonly kind: "lost" }
  | { readonly kind: "ready"; readonly payload: Payload };

export function retryTarget(edit: StoryboardEdit): StoryTarget {
  return {
    selected: edit.selected,
    ...(edit.shotIds && { shotIds: edit.shotIds }),
    ...(edit.figures && { figures: edit.figures }),
    ...(edit.styleFrames && !edit.figures && { styleFrames: true }),
    ...(edit.variants !== undefined &&
      !edit.figures &&
      !edit.styleFrames && { variants: edit.variants }),
    ...(edit.region && { region: edit.region }),
    ...(edit.subjects !== undefined && { subjects: edit.subjects }),
  };
}

function storyboardFor(
  board: BoardPage,
  plan: Concept,
  target: StoryTarget,
): Option.Option<StoryboardEdit> {
  const seen = target.shotIds ? Option.some(target) : followShots(board.plan.shots, target);
  const matched = Option.flatMap(seen, (selection) => followShots(plan.shots, selection));

  if (Option.isNone(matched) || matched.value.figures?.length !== target.figures?.length)
    return Option.none();

  const { selected, shotIds, variants, styleFrames, figures, region, subjects } = matched.value;

  return Option.some({
    parent: board.creative.parent ?? board.feedback.id,
    ...(board.creative.base && { base: board.creative.base }),
    plan,
    selected,
    ...(shotIds !== undefined && { shotIds }),
    ...(variants !== undefined && { variants }),
    ...(styleFrames !== undefined && { styleFrames }),
    ...(figures !== undefined && { figures }),
    ...(region !== undefined && { region }),
    ...(subjects !== undefined && { subjects }),
  });
}

export function selectionPayload(
  board: BoardPage,
  plan: Concept,
  canvas: PlanningCanvas,
  { target, items }: StorySelection,
): SelectionPayload {
  const ids = filterCanvasIds(canvas.items, items);

  const storyboard =
    target === undefined ? Option.none<StoryboardEdit>() : storyboardFor(board, plan, target);

  if (
    ids.length !== items.length ||
    (target !== undefined && Option.isNone(storyboard)) ||
    (target?.variants !== undefined && ids.length > 0)
  )
    return { kind: "lost" };

  if (ids.length === 0)
    return Option.isNone(storyboard)
      ? { kind: "empty" }
      : { kind: "ready", payload: { storyboard: storyboard.value } };

  return {
    kind: "ready",
    payload: {
      canvas: { selected: ids },
      ...(Option.isSome(storyboard) && { storyboard: storyboard.value }),
    },
  };
}
