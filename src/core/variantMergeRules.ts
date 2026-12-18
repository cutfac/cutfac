import type { Composition, FrameRange } from "./composition.ts";
import type { Scene, Visual } from "./compositionScene.ts";
import type { MergeItem, MergePart, MergeSide } from "./variantMergeTypes.ts";

export type Location = "inside" | "edge" | "outside";

export type ItemLayer = NonNullable<MergeItem["layer"]>;

export interface InternalItem {
  readonly item: MergeItem;
  readonly sort: number;
}

export interface MergeContext {
  readonly current: Composition;
  readonly range: FrameRange;
  readonly choices: Readonly<Record<string, MergeSide>> | undefined;
  readonly totalCurrent: number;
  readonly totalVariant: number;
  readonly single: (scene: Scene) => Composition;
  readonly items: InternalItem[];
  taken: number;
  outside: number;
}

export type Resolution =
  | { readonly type: "current" }
  | { readonly type: "variant" }
  | { readonly type: "detail"; readonly scene: Scene }
  | { readonly type: "none" };

export function judgeRanges(ranges: readonly FrameRange[], range: FrameRange): Location {
  if (ranges.length === 0) return "outside";
  let allInside = true;
  let anyOverlap = false;

  for (const touched of ranges) {
    if (touched.from < range.from || touched.until > range.until) allInside = false;

    if (touched.from < range.until && touched.until > range.from) anyOverlap = true;
  }

  if (allInside) return "inside";

  if (!anyOverlap) return "outside";

  return "edge";
}

export function judgePoint(point: number, range: FrameRange): Location {
  return range.from <= point && point <= range.until ? "inside" : "outside";
}

export function judgeMusic(total: number, range: FrameRange): Location {
  return judgeRanges([{ from: 0, until: total }], range);
}

export function choiceFor(ctx: MergeContext, id: string): MergeSide {
  return ctx.choices?.[id] === "theirs" ? "theirs" : "mine";
}

export function layerInfo(
  id: string,
  currentLayer: Visual | undefined,
  variantLayer: Visual | undefined,
  baseLayer: Visual | undefined,
): ItemLayer {
  const kind: ItemLayer["kind"] = (currentLayer ?? variantLayer ?? baseLayer)?.kind ?? "text";
  const mine = currentLayer?.kind === "text" ? currentLayer.text : undefined;
  const theirs = variantLayer?.kind === "text" ? variantLayer.text : undefined;

  return {
    id,
    kind,
    ...(mine !== undefined && { mine }),
    ...(theirs !== undefined && { theirs }),
  };
}

export interface DecisionInput {
  readonly kind: "change" | "conflict";
  readonly id: string;
  readonly part: MergePart;
  readonly scene: string;
  readonly layer: ItemLayer | undefined;
  readonly mine: FrameRange | undefined;
  readonly theirs: FrameRange | undefined;
  readonly location: Location;
  readonly insertionP: number | undefined;
}

function pushItem(
  ctx: MergeContext,
  input: DecisionInput,
  kind: MergeItem["kind"],
  choice: MergeSide,
): void {
  const item: MergeItem = {
    id: input.id,
    kind,
    part: input.part,
    scene: input.scene,
    ...(input.layer !== undefined && { layer: input.layer }),
    mine: input.mine,
    theirs: input.theirs,
    choice,
  };

  ctx.items.push({ item, sort: input.mine?.from ?? input.insertionP ?? 0 });
}

export function decide(ctx: MergeContext, input: DecisionInput): "apply" | "keep" {
  const choice = choiceFor(ctx, input.id);

  if (input.kind === "change") {
    if (input.location === "inside") {
      ctx.taken += 1;

      return "apply";
    }

    if (input.location === "outside") {
      ctx.outside += 1;

      return "keep";
    }

    pushItem(ctx, input, "edge", choice);

    if (choice === "theirs") {
      ctx.taken += 1;

      return "apply";
    }

    return "keep";
  }

  if (input.location === "outside") {
    ctx.outside += 1;

    return "keep";
  }

  pushItem(ctx, input, "conflict", choice);

  if (choice === "theirs") {
    ctx.taken += 1;

    return "apply";
  }

  return "keep";
}
