import { expect, test } from "bun:test";

import { Result } from "effect";

import { applyCanvasEdit, type CanvasEdit } from "../src/core/canvasChange.ts";
import { canvasLayout } from "../src/core/canvasLayout.ts";
import { undoCanvasEdit } from "../src/core/canvasUndo.ts";
import type { CanvasItem } from "../src/core/planningCanvas.ts";

const note = { kind: "note", id: "note", x: 300, y: 0, text: "Reveal" } as const;

const arrow = {
  kind: "arrow",
  id: "pan",
  x: 40,
  y: 88,
  start: { x: 0, y: 0 },
  end: { x: 20, y: 0, bind: { to: "note" } },
} as const;

const box = { kind: "rect", id: "subject", x: 300, y: 40, w: 160, h: 120 } as const;

const apply = (items: readonly CanvasItem[], ops: CanvasEdit["ops"], selected: string[] = []) =>
  applyCanvasEdit({
    canvas: { items },
    request: { selected, revision: 1 },
    edit: { ops },
    feedback: "sketch",
    stamp: 2,
    at: "t2",
  });

test("a figure id makes repeated additions safe without allowing a different figure to take it", () => {
  const ops: CanvasEdit["ops"] = [
    { op: "add", figure: { ...box, size: "m" } },
    {
      op: "add",
      figure: { kind: "arrow", id: "pan", start: { x: 40, y: 100 }, end: { to: "subject" } },
    },
  ];

  const first = Result.getOrThrow(apply([], ops));
  const again = Result.getOrThrow(apply(first.canvas.items, ops));

  expect(first.applied.added).toEqual(["subject", "pan"]);
  expect(again.applied.skipped).toEqual([
    { id: "subject", reason: "already on the canvas" },
    { id: "pan", reason: "already on the canvas" },
  ]);
  expect(again.record.entries).toEqual([]);

  const conflict = apply(first.canvas.items, [{ op: "add", figure: { ...box, x: 100 } }]);

  expect(Result.isFailure(conflict) && conflict.failure.message).toContain("subject");
});

test("relative-coordinate rounding cannot turn an identical arrow into an id conflict", () => {
  const oval = { id: "spot", kind: "ellipse", x: 50, y: 120, w: 55, h: 80 } as const;

  const figure = {
    id: "walk",
    kind: "arrow",
    start: { to: "spot" },
    end: { x: 700.1, y: 52.2 },
    bend: 2,
  } as const;

  const { canvas } = Result.getOrThrow(apply([oval], [{ op: "add", figure }]));
  const again = Result.getOrThrow(apply(canvas.items, [{ op: "add", figure }]));

  expect(again.applied.skipped).toEqual([{ id: "walk", reason: "already on the canvas" }]);

  const different = apply(canvas.items, [
    { op: "add", figure: { ...figure, end: { x: 700.2, y: 52.2 } } },
  ]);

  expect(Result.isFailure(different) && different.failure.message).toContain("walk");
});

test("a selected box can be resized and labeled while an added arrow points to an unselected note", () => {
  const result = Result.getOrThrow(
    apply(
      [note, box],
      [
        { op: "resize", id: "subject", w: 64, h: 32 },
        { op: "style", id: "subject", fill: "semi", color: "blue" },
        { op: "write", id: "subject", text: "Camera" },
        { op: "add", figure: { kind: "arrow", start: { x: 10, y: 88 }, end: { to: "note" } } },
      ],
      ["subject"],
    ),
  );

  expect(result.applied.changed).toEqual(["subject"]);
  expect(result.canvas.items[0]).toEqual(note);
  expect(result.canvas.items[1]).toMatchObject({
    w: 64,
    h: 32,
    fill: "semi",
    color: "blue",
    text: "Camera",
  });
  expect(result.canvas.items[2]).toMatchObject({ end: { bind: { to: "note" } } });
});

test("a selection permits editing a new figure and refreshing the arrow bound to it in the same call", () => {
  const result = Result.getOrThrow(
    apply(
      [note, arrow],
      [
        { op: "add", figure: { kind: "text", id: "label", x: 300, y: 76.3, text: "Here" } },
        { op: "resize", id: "label", w: 80 },
        { op: "connect", id: "pan", end: { to: "label" } },
        { op: "write", id: "pan", text: "Move" },
        { op: "move", id: "label", x: 500, y: 76.3 },
      ],
      ["pan"],
    ),
  );

  expect(result.applied).toMatchObject({ changed: ["pan"], added: ["label"] });
  expect(result.canvas.items[1]).toMatchObject({
    text: "Move",
    x: 40,
    end: { x: 455, bind: { to: "label" } },
  });
});

test("agents cannot add or leave an empty standalone text figure", () => {
  const text = { kind: "text", id: "title", x: 0, y: 0, text: "Open" } as const;

  for (const result of [
    apply([], [{ op: "add", figure: { ...text, text: "" } }]),
    apply([text], [{ op: "write", id: "title", text: "   " }]),
  ]) {
    expect(Result.isFailure(result) && result.failure.message).toContain("non-empty text");
  }
});

test("clearing a label removes just the label from the saved figure", () => {
  const { canvas } = Result.getOrThrow(
    apply(
      [{ ...box, text: "Camera" }],
      [
        { op: "write", id: "subject", text: "" },
        {
          op: "add",
          figure: { kind: "arrow", text: "", start: { x: 0, y: 0 }, end: { x: 90, y: 0 } },
        },
      ],
    ),
  );

  expect(canvas.items[0]).toEqual({ ...box, rev: 2 });
  expect(canvas.items[1]).not.toHaveProperty("text");
});

test("moving from the layout box translates only the free end, not the note-bound tip", () => {
  const items = [note, arrow];

  const layout = canvasLayout({
    version: 1,
    created: "now",
    versions: [],
    drafts: [],
    canvas: { items },
  });

  const visible = layout.items[1]!;

  const moved = Result.getOrThrow(
    apply(items, [{ op: "move", id: "pan", x: visible.x + 35, y: visible.y }]),
  );

  expect(moved.canvas.items[1]).toMatchObject({
    x: 75,
    y: 88,
    start: { x: 0, y: 0 },
    end: { x: 219.5, y: 0, bind: { to: "note" } },
  });
});

test("removal freezes a bound end at the visible outline, and one undo restores the note and binding", () => {
  const result = Result.getOrThrow(apply([note, arrow], [{ op: "remove", id: "note" }], ["note"]));
  const frozen = result.canvas.items[0];

  expect(result.applied).toMatchObject({ removed: ["note"], changed: ["pan"] });
  expect(frozen?.kind === "arrow" && frozen.end).toEqual({ x: 254.5, y: 0 });

  const undone = Result.getOrThrow(undoCanvasEdit(result.canvas, result.record, 3, "t3"));

  expect(undone.canvas.items).toEqual([
    { ...note, rev: 3 },
    { ...arrow, rev: 3 },
  ]);
});

test("only legacy undo freezes an unseen arrow with the agent's revision after a restore", () => {
  const result = Result.getOrThrow(apply([], [{ op: "add", figure: box }]));

  const later = {
    ...arrow,
    y: 100,
    end: { x: 20, y: 0, bind: { to: "subject" } },
    rev: 2,
  };

  const after = { items: [...result.canvas.items, later] };
  const { fingerprints: _, ...legacy } = result.record;
  const frozen = Result.getOrThrow(undoCanvasEdit(after, legacy, 4, "t4"));
  expect(frozen.canvas.items).toEqual([{ ...later, end: { x: 253.75, y: 0 }, rev: 4 }]);

  const undone = Result.getOrThrow(undoCanvasEdit(after, result.record, 4, "t4"));
  expect(undone.canvas).toEqual(after);
  expect(undone.record.undone?.skipped).toEqual([
    { id: "subject", reason: "changed after the agent's change" },
  ]);
});

test("undo leaves the target of a changed agent arrow but removes the other additions", () => {
  const result = Result.getOrThrow(
    apply(
      [],
      [
        { op: "add", figure: box },
        {
          op: "add",
          figure: { kind: "arrow", id: "pan", start: { x: 0, y: 0 }, end: { to: box.id } },
        },
        { op: "add", note: { x: 0, y: 200, text: "Extra" } },
      ],
    ),
  );

  const changed = result.canvas.items.map((item) =>
    item.kind === "arrow" ? { ...item, text: "Mine" } : item,
  );

  const undone = Result.getOrThrow(undoCanvasEdit({ items: changed }, result.record, 3, "t3"));
  expect(undone.canvas.items).toEqual(changed.slice(0, 2));
  expect(undone.record.undone?.skipped.map(({ id }) => id)).toEqual(["subject", "pan"]);
});

test("a missing, removed or connector target cannot leave a dangling binding", () => {
  const point = { op: "connect", id: "pan", end: { to: "subject" } } as const;

  for (const ops of [
    [point, { op: "add", figure: box }],
    [{ op: "add", figure: box }, { op: "remove", id: "subject" }, point],
    [{ ...point, end: { to: "pan" } }],
  ] satisfies CanvasEdit["ops"][]) {
    const result = apply([note, arrow], ops);

    expect(Result.isFailure(result) && result.failure.message).toContain("bind");
  }
});
