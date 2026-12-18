import type { CanvasSelectionView } from "./canvasLayout.ts";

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

const opsLine =
  'In canvas: {ops: [...]}: {op:"add", note:{x, y, text, w?, h?}} adds a note; {op:"move", id, x, y}; {op:"resize", id, w, h} resizes a note; {op:"write", id, text} replaces a note\'s text (at most 4000 characters, keeping the user\'s language and meaning when tidying text); {op:"cut", id, visual?, line?, purpose?, seconds?} changes a loose cut; {op:"remove", id} removes a note, reference or loose cut, never a row.';

/** Instructions for a request with `canvas`: the selected items and the agent's canvas ops. */
export function canvasInstructions(
  selection: CanvasSelectionView,
  language: string,
  storyboard: boolean,
): ReadonlyArray<string> {
  const intro = storyboard
    ? "Canvas changes are text and layout ops on the planning canvas: no media changes."
    : "Canvas request. This is a text and layout task on the planning canvas: no media, render or file changes.";

  const selected = selection.whole
    ? [
        "The user selected the whole canvas. Read get_item.canvas for the current layout of every item; you may change any item and add notes.",
      ]
    : ["Selected canvas items, as they are now:", JSON.stringify(selection.selected)];

  return [
    intro,
    ...selected,
    ...selectionWarnings(selection),
    selection.whole
      ? "You may change any item and add notes when helpful, for example a short label above a group."
      : "Change only the selected items and add notes when helpful, for example a short label above a group. Read get_item.canvas for the other items and keep clear of them.",
    "Coordinates are canvas units: x goes right, y goes down, and x/y are an item's top-left corner; sizes are w/h. Keep items at least 24 units apart and inside sensible bounds near the selection.",
    opsLine,
    nothingChanges,
    `Send everything in one resolve_feedback call with canvas: {ops: [...]} and a short resolution in ${language}, mentioning any items skipped because the user changed them after asking. The user can undo it in one step.`,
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
    'Canvas: the request targets the whole canvas. Read get_item.canvas for the layout. You may answer with planning as today, with canvas ops in resolve_feedback.canvas ({op:"add", note:{x, y, text, w?, h?}}, {op:"move", id, x, y}, {op:"resize", id, w, h}, {op:"write", id, text}, {op:"cut", id, visual?, line?, purpose?, seconds?}, {op:"remove", id}; x right, y down, x/y top-left, sizes w/h, keep items at least 24 units apart), or both in one call. Items the user changed after asking are skipped; mention them in the resolution. The user can undo it in one step. If nothing on the canvas should change (for example the user asked a question), leave out canvas and just resolve with your answer.',
    ...selectionWarnings(selection),
  ];
}
