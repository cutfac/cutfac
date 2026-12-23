import type { CanvasSelectionView } from "./canvasLayout.ts";
import { arrowMotionInstruction, figureStyles } from "./storyboard.ts";

const selectionWarnings = (selection: CanvasSelectionView) => [
  ...(selection.changedSinceRequest.length === 0
    ? []
    : [
        `Changed on the board after the request; ops on these are skipped, leave them as they are and mention them in your resolution: ${selection.changedSinceRequest.join(", ")}`,
      ]),
  ...(selection.missing.length === 0
    ? []
    : [`No longer on the canvas: ${selection.missing.join(", ")}`]),
];

const nothingChanges =
  "If nothing on the canvas should change (for example the user asked a question), leave out canvas and just resolve with your answer.";

const explicitWins =
  "Explicit wording in the request wins: if it asks to rewrite text, add a title/label/heading or remove an item, do that.";

const convergeLine =
  "Repeating the same request must converge: read get_item.canvas; if a note or figure with the same purpose (for example a title or label for the group) already exists near the selection, move or rewrite it instead of adding another, and an already tidy layout may need no ops.";

function scopeLines(selection: CanvasSelectionView): ReadonlyArray<string> {
  if (selection.whole)
    return [
      "Default scope for the whole canvas is arranging: change positions, sizes and grouping only. Rewrite note or cut text only when the request asks for it. The same goes for figure labels.",
      explicitWins,
    ];

  if (selection.selected.length >= 2 || selection.selected.some((item) => item.kind === "row"))
    return [
      "Default scope for this selection is arranging: change positions, sizes and grouping only. Do not rewrite note or cut text or figure labels, do not remove items, and do not add notes unless the request asks for a label, title or heading.",
      explicitWins,
    ];

  const single = selection.selected[0];

  if (single?.kind === "note" || single?.kind === "cut")
    return [
      "Default scope for a single selected item is its text: for a text-like request rewrite that item's text in place without moving or resizing it.",
      explicitWins,
    ];

  if (single !== undefined && single.kind !== "reference" && single.kind !== "row")
    return ["Edit the selected figure in place: change its text, style or geometry as requested."];

  return [];
}

const opsLines = [
  "Coordinates are canvas units: x goes right, y goes down, and x/y are the visible box's top-left corner; sizes are w/h. Keep items at least 24 units apart and inside sensible bounds near the selection.",
  'In canvas: {ops: [...]}: {op:"add", note:{x, y, text, w?, h?}} adds a note; {op:"move", id, x, y}; {op:"resize", id, w, h} resizes a note, rect or ellipse (w only for text); {op:"write", id, text} replaces a note\'s text (at most 4000 characters) or figure text or label (at most 2000). Keep the user\'s language and meaning when tidying text.',
  '{op:"cut", id, visual?, line?, purpose?, seconds?} changes a loose cut; {op:"remove", id} removes a note, reference, loose cut or figure, never a row.',
  '{op:"add", figure:{id?, kind, ...}} draws a rect/ellipse with x,y,w,h; text with x,y,text,w?; arrow/line with absolute start,end and optional bend; arrows take an optional motion camera|subject|entrance. Give figures ids to reference them later in these ops.',
  "Bend is the sideways offset at the midpoint in canvas units; positive bends left from start to end.",
  figureStyles,
  arrowMotionInstruction,
  "To point at something, bind an arrow: each end is {x,y} or {to:itemId} or {to:{row:rowId,cut:shotId}}. Targets may be unselected notes, references, loose cuts, row cuts, rects, ellipses or text. Lines never bind.",
  '{op:"style", id, color?, size?, fill?, motion?} changes a figure (fill only on rect/ellipse; motion only on arrow, null clears it); {op:"connect", id, start?, end?, bend?} edits an arrow or line. Move figures when arranging; bound arrows follow their targets, so don\'t move them separately.',
];

const reportLine =
  "Check canvas.skipped in the resolve_feedback result and mention each skipped op with its reason (a note already on the canvas, an identical figure, or the user changed it after asking). The user can undo it in one step.";

/** Instructions for a request with `canvas`: the selected items and the agent's canvas ops. */
export function canvasInstructions(
  selection: CanvasSelectionView,
  language: string,
  storyboard: boolean,
): ReadonlyArray<string> {
  const intro = storyboard
    ? "Canvas changes are text, layout and drawing ops on the planning canvas: no media changes. Use planning.changes for figures inside a cut."
    : "Canvas request. This is a text, layout and drawing task on the planning canvas: no media, render or file changes.";

  const selected = selection.whole
    ? [
        "The user selected the whole canvas. Read get_item.canvas for the current layout of every item; you may change any item and add notes and figures.",
      ]
    : ["Selected canvas items, as they are now:", JSON.stringify(selection.selected)];

  return [
    intro,
    ...selected,
    ...selectionWarnings(selection),
    ...scopeLines(selection),
    selection.whole
      ? "You may change any item on the canvas."
      : "Change only the selected items. Arrows may bind to unselected items; add notes or figures only when the request calls for it. Read get_item.canvas for the other items and keep clear of them.",
    ...opsLines,
    convergeLine,
    nothingChanges,
    `Send everything in one resolve_feedback call with canvas: {ops: [...]} and a short resolution in ${language}.`,
    reportLine,
    ...(storyboard
      ? [
          "If the request is only about arranging, leave out planning; the selected cuts stay as they are.",
          "When the request also has a planning result, send it in the same resolve_feedback call.",
        ]
      : []),
  ];
}

/** A short canvas note for chat on the canvas page with the whole canvas selected. */
export function creativeCanvasParagraph(selection: CanvasSelectionView) {
  return [
    "Canvas: the request targets the whole canvas. Read get_item.canvas for the layout. You may answer with planning as today, with canvas ops in resolve_feedback.canvas, or both in one call.",
    ...opsLines,
    "Default scope is arranging: change positions, sizes and grouping only. Rewrite note or cut text only when the request asks for it. The same goes for figure labels. Explicit wording wins.",
    convergeLine,
    reportLine,
    nothingChanges,
    ...selectionWarnings(selection),
  ];
}
