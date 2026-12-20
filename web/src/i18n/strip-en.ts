import { shotsOf, type ShotRef } from "../../../src/core/shotRef.ts";

/** `2–3`, `2, 5`: the cut numbers a reference names, runs joined with a dash. */
export function cutNumbers(cut: ShotRef) {
  const numbers = [...new Set(shotsOf(cut).map((entry) => entry.number))].toSorted((a, b) => a - b);
  const runs: string[] = [];
  let start = numbers[0]!;
  let end = start;

  for (const number of numbers.slice(1)) {
    if (number !== end + 1) {
      runs.push(start === end ? String(start) : `${start}–${end}`);
      start = number;
    }

    end = number;
  }

  runs.push(start === end ? String(start) : `${start}–${end}`);

  return runs.join(", ");
}

const piece = (part: { readonly index: number; readonly count: number }) =>
  `piece ${part.index}/${part.count}`;

const layers = (count: number) => (count === 1 ? "1 layer" : `${count} layers`);

export const stripEn = {
  strip: "Storyboard",
  show: "Show",
  hide: "Hide",
  cutLabel: (n: number) => `Cut ${n}`,
  shotPicture: "Picture",
  shotPictureHint: "What we see and hear",
  cutsLabel: (cut: ShotRef) =>
    `${cut.rest === undefined ? "Cut" : "Cuts"} ${cutNumbers(cut)}${cut.piece === undefined ? "" : ` · ${piece(cut.piece)}`}`,
  piece,
  multiSelectHint: "Shift-click to select several cuts",
  openOnCanvas: "View on canvas",
  openOnCanvasTip: "Open the plan that made this video, with these cuts selected",
  planningCanvas: "Planning canvas",
  planningCanvasTip: "Open the storyboard canvas on the working row",
  preview: "Preview",
  changedInVideo: "Changed in video",
  changedCut: (n: number) => `${n} · Changed in video`,
  changedPiece: (n: number, part: { readonly index: number; readonly count: number }) =>
    `${n} · ${piece(part)}`,
  missingCut: (n: number) => `${n} · Not in video`,
  changedTip: "This cut no longer plays as one continuous part of the video.",
  missingTip: "This cut is no longer in the video.",
  compareShortcut: "Compare the storyboard cut under the playhead",
  compareCut: (n: number) => `Compare cut ${n}`,
  compareCutTip: (n: number) => `Compare cut ${n} with its style frame`,
  compareTitle: (n: number) => `Cut ${n} · Style frame`,
  close: "Close comparison",
  frameRange: "Planned frame",
  setRepresentative: "Set as representative frame",
  saving: "Saving…",
  byAgent: "Chosen by agent",
  byUser: "Chosen by me",
  byAuto: "Auto",
  matches: "Same as the style frame",
  differs: "Differs from the style frame",
  changedStatus: "Changed in the video",
  missingLayer: (count: number) => `${layers(count)} missing`,
  hiddenLayer: (count: number) => `${layers(count)} hidden`,
  replacedLayer: (count: number) => `${layers(count)} replaced`,
  movedLayer: (count: number) => `${layers(count)} moved`,
  resizedLayer: (count: number) => `${layers(count)} resized`,
  movedReason: (count: number, px: number) =>
    `${layers(count)} ${count === 1 ? "is" : "are"} ${px}px off`,
  resizedReason: (count: number, planned: string, actual: string) =>
    `${layers(count)} resized (style ${planned} → video ${actual})`,
  moreReasons: (count: number) => `+${count} more`,
  apart: (count: number) => `${layers(count)} ${count === 1 ? "is" : "are"} no longer aligned`,
  noFrames: "This cut no longer plays in the video.",
  checkMatches: "Production check: same as style frame",
  checkDiffers: (n: number) =>
    `Production check: ${n} ${n === 1 ? "place differs" : "places differ"}`,
  checkChanged: "Production check: changed in video",
  checkTip: "From the saved style frame check.",
  currentLayersTip: "Counts the style frame layers used in the current video.",
};
