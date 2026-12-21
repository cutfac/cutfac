import { Option, Struct } from "effect";

import type { Composition, FrameRange } from "./composition.ts";
import { shotPieces } from "./shotContext.ts";
import { type ShotRef, shotsOf } from "./shotRef.ts";

/** Rounding may add one frame at either edge, never a gap between cuts. */
export function cutInRange(
  film: Composition,
  ref: ShotRef,
  range: FrameRange,
): Option.Option<ShotRef> {
  const cuts = shotsOf(ref);
  const slack = range.until - range.from > 1 ? 1 : 0;

  const pieces = cuts
    .flatMap(({ shot }) => {
      const runs = shotPieces(film, shot);

      return runs.flatMap(({ from, until }, index) =>
        until > range.from + slack && from < range.until - slack
          ? [{ shot, from, until, index: index + 1, count: runs.length }]
          : [],
      );
    })
    .toSorted((a, b) => a.from - b.from);

  const first = pieces[0];
  const last = pieces.at(-1);
  const order = [...new Set(pieces.map(({ shot }) => shot))];

  if (
    first === undefined ||
    last === undefined ||
    first.from > range.from + slack ||
    last.until < range.until - slack ||
    cuts.some(({ shot }, index) => order[index] !== shot) ||
    pieces.some(({ from }, index) => index > 0 && pieces[index - 1]?.until !== from)
  )
    return Option.none();

  if (ref.piece === undefined) return Option.some(ref);

  if (pieces.length !== 1) return Option.none();

  return Option.some(
    first.count === 1
      ? Struct.omit(ref, ["piece"])
      : { ...ref, piece: { index: first.index, count: first.count } },
  );
}

export function cutsNow(film: Composition, ref: ShotRef): Option.Option<FrameRange> {
  const pieces = shotsOf(ref).flatMap(({ shot }) => shotPieces(film, shot));

  if (pieces.length === 0) return Option.none();

  const { piece } = ref;

  if (piece !== undefined && piece.count === pieces.length)
    return Option.fromUndefinedOr(pieces[piece.index - 1]);

  return Option.some({
    from: Math.min(...pieces.map(({ from }) => from)),
    until: Math.max(...pieces.map(({ until }) => until)),
  });
}
