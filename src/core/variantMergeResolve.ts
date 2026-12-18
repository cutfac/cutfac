import { Schema } from "effect";

import type { Composition, FrameRange } from "./composition.ts";
import { audio } from "./compositionScene.ts";
import { mergeDetail } from "./variantMergeDetail.ts";
import {
  boundRange,
  pieceRange,
  samePieces,
  sameRoundedScene,
  sameTiming,
  type Piece,
  type Unit,
} from "./variantMergePieces.ts";
import {
  decide,
  judgeMusic,
  judgePoint,
  judgeRanges,
  type Location,
  type MergeContext,
  type Resolution,
} from "./variantMergeRules.ts";

const sameMusicValue = Schema.toEquivalence(Schema.UndefinedOr(audio));

const samePieceScene = (a: Piece, b: Piece): boolean => sameRoundedScene(a.rounded, b.rounded);

const equalMusic = (a: Composition["music"], b: Composition["music"]): boolean =>
  sameMusicValue(a, b);

interface LocationInfo {
  readonly location: Location;
  readonly insertionP: number | undefined;
}

function pieceLocation(
  current: Piece | undefined,
  insertionP: number | undefined,
  ctx: MergeContext,
): LocationInfo {
  if (current !== undefined)
    return { location: judgeRanges([pieceRange(current)], ctx.range), insertionP: undefined };
  const point = insertionP ?? 0;

  return { location: judgePoint(point, ctx.range), insertionP: point };
}

function coarseLocation(
  current: readonly Piece[],
  insertionP: number | undefined,
  ctx: MergeContext,
): LocationInfo {
  if (current.length > 0)
    return { location: judgeRanges(current.map(pieceRange), ctx.range), insertionP: undefined };

  const point = insertionP ?? 0;

  return { location: judgePoint(point, ctx.range), insertionP: point };
}

function resolveAligned(unit: Unit, ctx: MergeContext, insertionP: number | undefined): Resolution {
  const base = unit.byDoc.base[0];
  const current = unit.byDoc.current[0];
  const variant = unit.byDoc.variant[0];
  const mine: FrameRange | undefined = current === undefined ? undefined : pieceRange(current);
  const theirs: FrameRange | undefined = variant === undefined ? undefined : pieceRange(variant);
  const sceneId = current?.sceneId ?? variant?.sceneId ?? "";
  const itemId = `shot:${unit.key}`;

  const decidePiece = (kind: "change" | "conflict"): Resolution => {
    const info = pieceLocation(current, insertionP, ctx);

    const applied =
      decide(ctx, {
        kind,
        id: itemId,
        part: "shot",
        scene: sceneId,
        layer: undefined,
        mine,
        theirs,
        location: info.location,
        insertionP: info.insertionP,
      }) === "apply";

    if (applied) return variant === undefined ? { type: "none" } : { type: "variant" };

    return current === undefined ? { type: "none" } : { type: "current" };
  };

  if (base !== undefined && current !== undefined && variant !== undefined) {
    if (samePieceScene(variant, base) || samePieceScene(current, variant))
      return { type: "current" };

    const timingSame = sameTiming(base, current) && sameTiming(base, variant);

    if (samePieceScene(current, base)) {
      if (timingSame) return mergeDetail(base, current, variant, ctx);

      return decidePiece("change");
    }

    if (timingSame) return mergeDetail(base, current, variant, ctx);

    return decidePiece("conflict");
  }

  if (base !== undefined && current !== undefined) {
    if (samePieceScene(current, base)) return decidePiece("change");

    return decidePiece("conflict");
  }

  if (base !== undefined && variant !== undefined) {
    if (samePieceScene(variant, base)) return { type: "none" };

    return decidePiece("conflict");
  }

  if (base !== undefined) return { type: "none" };

  if (current !== undefined && variant !== undefined) {
    if (samePieceScene(current, variant)) return { type: "current" };

    return decidePiece("conflict");
  }

  if (current !== undefined) return { type: "current" };

  if (variant !== undefined) return decidePiece("change");

  return { type: "none" };
}

function resolveCoarse(unit: Unit, ctx: MergeContext, insertionP: number | undefined): Resolution {
  const base = unit.byDoc.base;
  const current = unit.byDoc.current;
  const variant = unit.byDoc.variant;
  const hasBase = base.length > 0;
  const hasCurrent = current.length > 0;
  const hasVariant = variant.length > 0;
  const mine: FrameRange | undefined = boundRange(current);
  const theirs: FrameRange | undefined = boundRange(variant);
  const sceneId = current[0]?.sceneId ?? variant[0]?.sceneId ?? "";
  const itemId = `shot:${unit.key}`;

  const decideShot = (kind: "change" | "conflict"): Resolution => {
    const info = coarseLocation(current, insertionP, ctx);

    const applied =
      decide(ctx, {
        kind,
        id: itemId,
        part: "shot",
        scene: sceneId,
        layer: undefined,
        mine,
        theirs,
        location: info.location,
        insertionP: info.insertionP,
      }) === "apply";

    if (applied) return hasVariant ? { type: "variant" } : { type: "none" };

    return hasCurrent ? { type: "current" } : { type: "none" };
  };

  if (hasBase && hasCurrent && hasVariant) {
    if (samePieces(variant, base) || samePieces(current, variant)) return { type: "current" };

    if (samePieces(current, base)) return decideShot("change");

    return decideShot("conflict");
  }

  if (hasBase && hasCurrent) {
    if (samePieces(current, base)) return decideShot("change");

    return decideShot("conflict");
  }

  if (hasBase && hasVariant) {
    if (samePieces(variant, base)) return { type: "none" };

    return decideShot("conflict");
  }

  if (hasBase) return { type: "none" };

  if (hasCurrent && hasVariant) {
    if (samePieces(current, variant)) return { type: "current" };

    return decideShot("conflict");
  }

  if (hasCurrent) return { type: "current" };

  if (hasVariant) return decideShot("change");

  return { type: "none" };
}

export function resolveTarget(
  unit: Unit,
  ctx: MergeContext,
  insertionP: number | undefined,
): Resolution {
  if (unit.kind === "ambiguous")
    return unit.byDoc.current.length > 0 ? { type: "current" } : { type: "none" };

  if (unit.kind === "aligned") return resolveAligned(unit, ctx, insertionP);

  return resolveCoarse(unit, ctx, insertionP);
}

export function resolveMusic(
  baseMusic: Composition["music"],
  currentMusic: Composition["music"],
  variantMusic: Composition["music"],
  ctx: MergeContext,
): Composition["music"] {
  const hasBase = baseMusic !== undefined;
  const hasCurrent = currentMusic !== undefined;
  const hasVariant = variantMusic !== undefined;

  const mine: FrameRange | undefined =
    currentMusic === undefined ? undefined : { from: 0, until: ctx.totalCurrent };

  const theirs: FrameRange | undefined =
    variantMusic === undefined ? undefined : { from: 0, until: ctx.totalVariant };

  const location = judgeMusic(ctx.totalCurrent, ctx.range);

  const decideMusic = (kind: "change" | "conflict"): "apply" | "keep" =>
    decide(ctx, {
      kind,
      id: "music",
      part: "music",
      scene: "",
      layer: undefined,
      mine,
      theirs,
      location,
      insertionP: undefined,
    });

  const result = (applied: boolean): Composition["music"] =>
    applied ? variantMusic : currentMusic;

  if (hasBase && hasCurrent && hasVariant) {
    if (equalMusic(variantMusic, baseMusic) || equalMusic(currentMusic, variantMusic))
      return currentMusic;

    if (equalMusic(currentMusic, baseMusic)) return result(decideMusic("change") === "apply");

    return result(decideMusic("conflict") === "apply");
  }

  if (hasBase && hasCurrent) {
    const kind = equalMusic(currentMusic, baseMusic) ? "change" : "conflict";

    return result(decideMusic(kind) === "apply");
  }

  if (hasBase && hasVariant) {
    if (equalMusic(variantMusic, baseMusic)) return currentMusic;

    return result(decideMusic("conflict") === "apply");
  }

  if (hasBase) return currentMusic;

  if (hasCurrent && hasVariant) {
    if (equalMusic(currentMusic, variantMusic)) return currentMusic;

    return result(decideMusic("conflict") === "apply");
  }

  if (hasCurrent) return currentMusic;

  if (hasVariant) return result(decideMusic("change") === "apply");

  return currentMusic;
}
