import type { Scene } from "./compositionScene.ts";
import {
  boundRange,
  roundScene,
  sameRoundedScene,
  type Alignment,
  type Piece,
  type Unit,
} from "./variantMergePieces.ts";
import { resolveTarget } from "./variantMergeResolve.ts";
import type { MergeContext, Resolution } from "./variantMergeRules.ts";

export interface ResolvedPiece {
  readonly target: Unit;
  readonly scene: Scene;
  readonly origin: "current" | "variant" | "new";
  readonly currentSource: Piece | undefined;
  readonly variantSource: Piece | undefined;
  readonly chosenSource: Piece | undefined;
  readonly chosenDoc: "current" | "variant" | undefined;
  readonly clipId: string;
  readonly insertionP: number | undefined;
}

function ambiguousPieces(unit: Unit): ResolvedPiece[] {
  return unit.byDoc.current.map((piece) => ({
    target: unit,
    scene: piece.scene,
    origin: "current",
    currentSource: piece,
    variantSource: undefined,
    chosenSource: piece,
    chosenDoc: undefined,
    clipId: piece.clip.id,
    insertionP: undefined,
  }));
}

function piecesForUnit(unit: Unit, resolution: Resolution, insertionP: number | undefined) {
  if (resolution.type === "none") return [];
  const missing = unit.byDoc.current.length === 0;
  const missingP = missing ? insertionP : undefined;

  if (resolution.type === "current") {
    const result: ResolvedPiece[] = [];

    for (const piece of unit.byDoc.current) {
      if (unit.kind === "aligned") {
        result.push({
          target: unit,
          scene: piece.scene,
          origin: "current",
          currentSource: piece,
          variantSource: unit.byDoc.variant[0],
          chosenSource: undefined,
          chosenDoc: undefined,
          clipId: piece.clip.id,
          insertionP: undefined,
        });
      } else {
        result.push({
          target: unit,
          scene: piece.scene,
          origin: "current",
          currentSource: piece,
          variantSource: undefined,
          chosenSource: piece,
          chosenDoc: "current",
          clipId: piece.clip.id,
          insertionP: undefined,
        });
      }
    }

    return result;
  }

  if (resolution.type === "variant") {
    const result: ResolvedPiece[] = [];

    for (const piece of unit.byDoc.variant) {
      if (unit.kind === "aligned") {
        result.push({
          target: unit,
          scene: piece.scene,
          origin: "variant",
          currentSource: unit.byDoc.current[0],
          variantSource: piece,
          chosenSource: undefined,
          chosenDoc: undefined,
          clipId: piece.clip.id,
          insertionP: missingP,
        });
      } else {
        result.push({
          target: unit,
          scene: piece.scene,
          origin: "variant",
          currentSource: undefined,
          variantSource: piece,
          chosenSource: piece,
          chosenDoc: "variant",
          clipId: piece.clip.id,
          insertionP: missingP,
        });
      }
    }

    return result;
  }

  const currentPiece = unit.byDoc.current[0];
  const variantPiece = unit.byDoc.variant[0];

  if (currentPiece === undefined) return [];
  const scene = resolution.scene;
  const rounded = roundScene(scene);
  let origin: "current" | "variant" | "new" = "new";

  if (sameRoundedScene(currentPiece.rounded, rounded)) origin = "current";
  else if (variantPiece !== undefined && sameRoundedScene(variantPiece.rounded, rounded))
    origin = "variant";

  return [
    {
      target: unit,
      scene,
      origin,
      currentSource: currentPiece,
      variantSource: variantPiece,
      chosenSource: undefined,
      chosenDoc: undefined,
      clipId: currentPiece.clip.id,
      insertionP: undefined,
    },
  ];
}

function mapVariantPieces(
  unit: Unit,
  resultPieces: readonly ResolvedPiece[],
  map: Map<Piece, ResolvedPiece>,
): void {
  if (resultPieces.length === 0) return;
  const last = resultPieces.at(-1);

  if (last === undefined) return;

  for (const variantPiece of unit.byDoc.variant) {
    const direct = resultPieces.find((piece) => piece.variantSource === variantPiece);

    if (direct !== undefined) {
      map.set(variantPiece, direct);
      continue;
    }

    let matched: ResolvedPiece | undefined = undefined;

    for (const piece of resultPieces) {
      const key = piece.currentSource?.key ?? piece.variantSource?.key;

      if (key === variantPiece.key) matched = piece;
    }

    map.set(variantPiece, matched ?? last);
  }
}

export function currentEndOfResult(entry: ResolvedPiece): number {
  if (entry.insertionP !== undefined) return entry.insertionP;

  if (entry.currentSource !== undefined) return entry.currentSource.until;
  const currentPieces = entry.target.byDoc.current;

  if (entry.variantSource !== undefined && currentPieces.length > 0) {
    const matched = currentPieces.find((piece) => piece.key === entry.variantSource?.key);

    if (matched !== undefined) return matched.until;
  }

  const range = boundRange(currentPieces);

  if (range !== undefined) return range.until;

  return 0;
}

export function orderResolvedPieces(
  alignment: Alignment,
  resolutions: Map<Unit, Resolution>,
  ctx: MergeContext,
): ResolvedPiece[] {
  const { piecesByDoc, pieceUnit } = alignment;

  for (const piece of piecesByDoc.current) {
    const unit = pieceUnit.get(piece);

    if (unit === undefined || unit.kind === "ambiguous") continue;

    if (!resolutions.has(unit)) resolutions.set(unit, resolveTarget(unit, ctx, undefined));
  }

  const unitPieces = new Map<Unit, ResolvedPiece[]>();
  const variantToResult = new Map<Piece, ResolvedPiece>();

  for (const unit of alignment.units) {
    if (unit.kind === "ambiguous") {
      const list = ambiguousPieces(unit);
      unitPieces.set(unit, list);
      mapVariantPieces(unit, list, variantToResult);
      continue;
    }

    const resolution = resolutions.get(unit);

    if (resolution === undefined) continue;
    const list = piecesForUnit(unit, resolution, undefined);
    unitPieces.set(unit, list);
    mapVariantPieces(unit, list, variantToResult);
  }

  const ordered: ResolvedPiece[] = [];
  const inOrder = new Set<ResolvedPiece>();
  const emittedUnits = new Set<Unit>();

  const append = (piece: ResolvedPiece) => {
    ordered.push(piece);
    inOrder.add(piece);
  };

  for (const currentPiece of piecesByDoc.current) {
    const unit = pieceUnit.get(currentPiece);

    if (unit === undefined) continue;

    if (unit.kind === "ambiguous") {
      const list = unitPieces.get(unit) ?? [];
      const result = list.find((piece) => piece.currentSource === currentPiece);

      if (result !== undefined) append(result);
      continue;
    }

    const resolution = resolutions.get(unit);

    if (resolution === undefined || resolution.type === "none") continue;
    const list = unitPieces.get(unit) ?? [];

    if (resolution.type === "current") {
      const result = list.find((piece) => piece.currentSource === currentPiece);

      if (result !== undefined) append(result);
    } else {
      if (emittedUnits.has(unit)) continue;
      emittedUnits.add(unit);

      for (const piece of list) append(piece);
    }
  }

  let lastNeighbor: ResolvedPiece | undefined = undefined;

  const insertAfterNeighbor = (list: readonly ResolvedPiece[]) => {
    if (list.length === 0) return;

    if (lastNeighbor === undefined) {
      ordered.unshift(...list);

      for (const piece of list) inOrder.add(piece);

      return;
    }

    const at = ordered.indexOf(lastNeighbor);

    if (at === -1) {
      ordered.push(...list);

      for (const piece of list) inOrder.add(piece);

      return;
    }

    ordered.splice(at + 1, 0, ...list);

    for (const piece of list) inOrder.add(piece);
  };

  for (const variantPiece of piecesByDoc.variant) {
    const unit = pieceUnit.get(variantPiece);

    if (unit === undefined) continue;

    if (unit.kind !== "ambiguous" && !resolutions.has(unit)) {
      const point = lastNeighbor === undefined ? 0 : currentEndOfResult(lastNeighbor);
      const resolution = resolveTarget(unit, ctx, point);
      resolutions.set(unit, resolution);
      const list = piecesForUnit(unit, resolution, point);
      unitPieces.set(unit, list);
      mapVariantPieces(unit, list, variantToResult);
      insertAfterNeighbor(list);
    }

    const mapped = variantToResult.get(variantPiece);

    if (mapped !== undefined && inOrder.has(mapped)) lastNeighbor = mapped;
  }

  return ordered;
}
