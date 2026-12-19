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

const explicitWins =
  "Explicit wording in the request wins: if it asks to rewrite text, add a title/label/heading or remove an item, do that.";

const convergeLine =
  "Repeating the same request must converge: read get_item.canvas; if a note with the same purpose (for example a title or label for the group) already exists near the selection, move or rewrite it instead of adding another, and an already tidy layout may need no ops.";

function scopeLines(selection: CanvasSelectionView): ReadonlyArray<string> {
  if (selection.whole)
    return [
      "Default scope for the whole canvas is arranging: change positions, sizes and grouping only. Rewrite note or cut text only when the request asks for it.",
      explicitWins,
    ];

  if (selection.selected.length >= 2 || selection.selected.some((item) => item.kind === "row"))
    return [
      "Default scope for this selection is arranging: change positions, sizes and grouping only. Do not rewrite note or cut text, do not remove items, and do not add notes unless the request asks for a label, title or heading.",
      explicitWins,
    ];

  const single = selection.selected[0];

  if (single?.kind === "note" || single?.kind === "cut")
    return [
      "Default scope for a single selected item is its text: for a text-like request rewrite that item's text in place without moving or resizing it.",
      explicitWins,
    ];

  return [];
}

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
    ...scopeLines(selection),
    selection.whole
      ? "You may change any item on the canvas."
      : "Change only the selected items. Read get_item.canvas for the other items and keep clear of them.",
    "Coordinates are canvas units: x goes right, y goes down, and x/y are an item's top-left corner; sizes are w/h. Keep items at least 24 units apart and inside sensible bounds near the selection.",
    opsLine,
    convergeLine,
    nothingChanges,
    `Send everything in one resolve_feedback call with canvas: {ops: [...]} and a short resolution in ${language}. Check canvas.skipped in the resolve_feedback result and mention each skipped op with its reason (a note already on the canvas, or the user changed it after asking). The user can undo it in one step.`,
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
    'Canvas: the request targets the whole canvas. Read get_item.canvas for the layout. You may answer with planning as today, with canvas ops in resolve_feedback.canvas ({op:"add", note:{x, y, text, w?, h?}}, {op:"move", id, x, y}, {op:"resize", id, w, h}, {op:"write", id, text}, {op:"cut", id, visual?, line?, purpose?, seconds?}, {op:"remove", id}; x right, y down, x/y top-left, sizes w/h, keep items at least 24 units apart), or both in one call. Default scope is arranging: change positions, sizes and grouping only, and rewrite note or cut text only when the request asks for it; explicit wording wins. Repeating the same request must converge: move or rewrite an existing note with the same purpose near the selection instead of adding another, and an already tidy layout may need no ops. Check canvas.skipped in the resolve_feedback result and mention each skipped op with its reason (a note already on the canvas, or the user changed it after asking). The user can undo it in one step. If nothing on the canvas should change (for example the user asked a question), leave out canvas and just resolve with your answer.',
    ...selectionWarnings(selection),
  ];
}
