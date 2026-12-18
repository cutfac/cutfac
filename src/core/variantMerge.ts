import { Result, Schema } from "effect";

import { Composition, changedRanges, totalFrames, type FrameRange } from "./composition.ts";
import type { Scene } from "./compositionScene.ts";
import { assembleScenes } from "./variantMergeAssemble.ts";
import { orderResolvedPieces } from "./variantMergeOrder.ts";
import {
  alignPieces,
  boundRange,
  pieceRange,
  samePieces,
  type Alignment,
  type Piece,
  type Unit,
} from "./variantMergePieces.ts";
import { resolveMusic } from "./variantMergeResolve.ts";
import type { MergeContext, Resolution } from "./variantMergeRules.ts";
import type { Merge, MergeInput, MergeUnavailable } from "./variantMergeTypes.ts";

export type {
  Merge,
  MergeBlock,
  MergeInput,
  MergeItem,
  MergePart,
  MergeSide,
  MergeUnavailable,
} from "./variantMergeTypes.ts";

const FORMAT_MESSAGE =
  "This version changes the video's format, so only the whole version can be picked.";

const ORDER_MESSAGE = "This version moves shots around, so only the whole version can be picked.";

const AMBIGUOUS_MESSAGE =
  "This version uses the same shot more than once here, so its part can't be matched. Select another range or pick the whole version.";

const RANGE_MESSAGE = "Select a range inside the film.";

const valid = Schema.decodeUnknownResult(Composition, { onExcessProperty: "error" });

function sameFormat(base: Composition, current: Composition, variant: Composition): boolean {
  return (
    base.output === current.output &&
    base.output === variant.output &&
    base.width === current.width &&
    base.width === variant.width &&
    base.height === current.height &&
    base.height === variant.height &&
    base.fps.num === current.fps.num &&
    base.fps.num === variant.fps.num &&
    base.fps.den === current.fps.den &&
    base.fps.den === variant.fps.den
  );
}

function overlaps(range: FrameRange, other: FrameRange): boolean {
  return range.from < other.until && range.until > other.from;
}

function anyPieceOverlaps(pieces: readonly Piece[], range: FrameRange): boolean {
  return pieces.some((piece) => overlaps(pieceRange(piece), range));
}

function lcsMatched(a: readonly Unit[], b: readonly Unit[]): Set<Unit> {
  const n = a.length;
  const m = b.length;
  const dp: Int32Array[] = [];

  for (let i = 0; i <= n; i++) dp.push(new Int32Array(m + 1));

  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i];
    const next = dp[i + 1];

    if (row === undefined || next === undefined) continue;
    const left = a[i];

    for (let j = m - 1; j >= 0; j--) {
      const right = b[j];
      row[j] = left === right ? (next[j + 1] ?? 0) + 1 : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
    }
  }

  const matched = new Set<Unit>();
  let i = 0;
  let j = 0;

  while (i < n && j < m) {
    if (a[i] === b[j]) {
      const unit = a[i];

      if (unit !== undefined) matched.add(unit);
      i++;
      j++;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) i++;
    else j++;
  }

  return matched;
}

function insertionPoint(variantFrom: number, variantTargets: readonly Unit[]): number {
  let anchor = 0;

  for (const target of variantTargets) {
    const first = target.byDoc.variant[0];

    if (first === undefined) continue;

    if (first.from >= variantFrom) break;
    const current = target.byDoc.current;

    if (current.length > 0) {
      const range = boundRange(current);

      if (range !== undefined) anchor = range.until;
    }
  }

  return anchor;
}

function orderedUnitsFromPieces(pieces: readonly Piece[], pieceUnit: ReadonlyMap<Piece, Unit>) {
  const units: Unit[] = [];
  const seen = new Set<Unit>();

  for (const piece of pieces) {
    const unit = pieceUnit.get(piece);

    if (unit === undefined || seen.has(unit)) continue;
    seen.add(unit);
    units.push(unit);
  }

  return units;
}

export function mergeVariant(input: MergeInput): Result.Result<Merge, MergeUnavailable> {
  const { base, current, variant, range } = input;

  if (!sameFormat(base, current, variant))
    return Result.fail({ reason: "format", message: FORMAT_MESSAGE });

  const totalCurrent = totalFrames(current);

  if (
    !Number.isInteger(range.from) ||
    !Number.isInteger(range.until) ||
    range.from < 0 ||
    range.from >= range.until ||
    range.until > totalCurrent
  )
    return Result.fail({ reason: "invalid", message: RANGE_MESSAGE });

  const alignment: Alignment = alignPieces(base, current, variant);
  const { pieceUnit, piecesByDoc } = alignment;
  const variantTargets: Unit[] = [];
  const variantSeen = new Set<Unit>();

  for (const piece of piecesByDoc.variant) {
    const unit = pieceUnit.get(piece);

    if (unit === undefined || unit.kind === "ambiguous" || variantSeen.has(unit)) continue;
    variantSeen.add(unit);
    variantTargets.push(unit);
  }

  let ambiguousOutside = 0;

  for (const unit of alignment.units) {
    if (unit.kind !== "ambiguous") continue;
    const currentPieces = unit.byDoc.current;

    if (currentPieces.length > 0) {
      if (anyPieceOverlaps(currentPieces, range))
        return Result.fail({ reason: "ambiguous", message: AMBIGUOUS_MESSAGE });
    } else {
      const firstVariant = unit.byDoc.variant[0];

      if (firstVariant !== undefined) {
        const point = insertionPoint(firstVariant.from, variantTargets);

        if (range.from <= point && point <= range.until)
          return Result.fail({ reason: "ambiguous", message: AMBIGUOUS_MESSAGE });
      }
    }

    if (!samePieces(unit.byDoc.variant, unit.byDoc.base)) ambiguousOutside += 1;
  }

  const baseTargets = orderedUnitsFromPieces(piecesByDoc.base, pieceUnit).filter(
    (unit) => unit.kind !== "ambiguous",
  );

  const variantTargetSet = new Set(variantTargets);
  const matched = lcsMatched(baseTargets, variantTargets);

  for (const unit of baseTargets) {
    if (!variantTargetSet.has(unit) || matched.has(unit)) continue;

    if (anyPieceOverlaps(unit.byDoc.current, range))
      return Result.fail({ reason: "order", message: ORDER_MESSAGE });
  }

  const { music: _music, ...withoutMusic } = current;
  const single = (scene: Scene): Composition => ({ ...withoutMusic, scenes: [scene] });

  const ctx: MergeContext = {
    current,
    range,
    choices: input.choices,
    totalCurrent,
    totalVariant: totalFrames(variant),
    single,
    items: [],
    taken: 0,
    outside: ambiguousOutside,
  };

  const resolvedPieces = orderResolvedPieces(alignment, new Map<Unit, Resolution>(), ctx);

  const music = resolveMusic(base.music, current.music, variant.music, ctx);
  const scenes = assembleScenes(resolvedPieces, ctx, [base, current, variant]);

  const filmCandidate: Composition = {
    ...withoutMusic,
    scenes,
    ...(music !== undefined && { music }),
  };

  const checked = valid(filmCandidate);

  if (Result.isFailure(checked))
    return Result.fail({ reason: "invalid", message: checked.failure.message });

  const items = ctx.items.toSorted((a, b) => a.sort - b.sort).map((entry) => entry.item);
  const changes = changedRanges(current, filmCandidate);

  return Result.succeed({
    film: filmCandidate,
    items,
    taken: ctx.taken,
    outside: ctx.outside,
    changes,
  });
}
