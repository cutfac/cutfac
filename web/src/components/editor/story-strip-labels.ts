import type { Messages } from "../../i18n/index.ts";
import { pieceOf, type CutMapSegment } from "../../lib/cut-map.ts";

export interface StripSegmentLabel {
  /** Visible text; narrow strip items truncate long labels. */
  readonly label: string;
  /** Accessible name, which keeps the changed-in-video meaning that colour alone would carry. */
  readonly ariaLabel: string;
  readonly title: string;
}

/** The visible label and hover title of a clickable story strip item. */
export function stripSegmentLabel(
  segments: readonly CutMapSegment[],
  index: number,
  t: Messages["strip"],
): StripSegmentLabel | undefined {
  const segment = segments[index];

  if (segment === undefined || segment.kind === "extra" || segment.shot.id === undefined)
    return undefined;

  const line = [segment.shot.line.trim(), segment.shot.purpose.trim()].filter(Boolean).join("\n");
  const description = line || segment.shot.visual;

  if (segment.kind === "changed") {
    const piece = pieceOf(segments, index);
    const split = piece !== undefined && piece.count > 1;
    const changed = t.changedCut(segment.number);

    return {
      label: split ? t.changedPiece(segment.number, piece) : changed,
      ariaLabel: split ? `${changed} · ${t.piece(piece)}` : changed,
      title: [
        split ? `${t.changedInVideo} · ${t.piece(piece)}` : t.changedInVideo,
        description,
        t.multiSelectHint,
      ].join("\n"),
    };
  }

  return {
    label: String(segment.number),
    ariaLabel: String(segment.number),
    title: [description, t.multiSelectHint].join("\n"),
  };
}
