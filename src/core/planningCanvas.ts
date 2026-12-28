import { Option, Result, Schema } from "effect";

import { CanvasCoordinate, CanvasFigure, CanvasId, placed } from "./canvasFigure.ts";
import { slugify } from "./fileName.ts";
import { Shot } from "./storyboard.ts";

export { CanvasCoordinate, CanvasId };

const id = CanvasId;

export const NoteText = Schema.String.check(Schema.isMaxLength(4000));

const coordinate = CanvasCoordinate;

const noteText = NoteText;

export const MAX_CANVAS_ITEMS = 400;

export const NOTE_MIN = { w: 120, h: 80 } as const;

export const NOTE_MAX = { w: 1600, h: 1600 } as const;

export const NoteWidth = Schema.Finite.check(
  Schema.isBetween({ minimum: NOTE_MIN.w, maximum: NOTE_MAX.w }),
);

export const NoteHeight = Schema.Finite.check(
  Schema.isBetween({ minimum: NOTE_MIN.h, maximum: NOTE_MAX.h }),
);

const isReferencePath = (path: string) => {
  if (!path.startsWith("references/")) return false;

  if (path.includes("\\") || /\p{Cc}/u.test(path)) return false;

  return path
    .slice("references/".length)
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");
};

export const CanvasNote = Schema.Struct({
  ...placed,
  kind: Schema.Literal("note"),
  text: noteText,
  w: Schema.optionalKey(NoteWidth),
  h: Schema.optionalKey(NoteHeight),
});

export const CanvasCut = Schema.Struct({ ...placed, kind: Schema.Literal("cut"), shot: Shot });

export const CanvasReference = Schema.Struct({
  ...placed,
  kind: Schema.Literal("reference"),
  path: Schema.NonEmptyString.check(
    Schema.isMaxLength(512),
    Schema.makeFilter(
      (path: string) => isReferencePath(path) || "Expected a path under references/",
      { title: "reference path" },
    ),
  ),
});

export const CanvasRow = Schema.Struct({
  ...placed,
  kind: Schema.Literal("row"),
  version: Schema.NonEmptyString,
});

export const CanvasItem = Schema.Union([
  CanvasNote,
  CanvasCut,
  CanvasReference,
  CanvasRow,
  ...CanvasFigure.members,
]).annotate({
  identifier: "CanvasItem",
  message:
    "Expected a canvas item whose kind is note, cut, reference, row, rect, ellipse, text, arrow or line",
});

export type CanvasItem = typeof CanvasItem.Type;

export type CanvasRow = typeof CanvasRow.Type;

export const PlanningCanvas = Schema.Struct({
  items: Schema.Array(CanvasItem).check(
    Schema.isMaxLength(MAX_CANVAS_ITEMS),
    Schema.makeFilter(
      (items) =>
        new Set(items.map((item) => item.id)).size === items.length ||
        "Give each canvas item a unique ID",
    ),
  ),
});

export type PlanningCanvas = typeof PlanningCanvas.Type;

export const RowPlace = Schema.Struct({ id, x: coordinate, y: coordinate });

const position = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const Expected = Schema.Union([
  Schema.Struct({ rev: position }),
  Schema.Struct({ absent: Schema.Literal(true) }),
]);

export type Expected = typeof Expected.Type;

export const CanvasOp = Schema.Union([
  Schema.Struct({ op: Schema.Literal("add"), item: CanvasItem }),
  Schema.Struct({
    op: Schema.Literal("put"),
    item: CanvasItem,
    index: Schema.optionalKey(position),
    expected: Schema.optionalKey(Expected),
  }),
  Schema.Struct({
    op: Schema.Literal("move"),
    id,
    x: coordinate,
    y: coordinate,
    expected: Schema.optionalKey(Expected),
  }),
  Schema.Struct({
    op: Schema.Literal("write"),
    id,
    text: noteText,
    expected: Schema.optionalKey(Expected),
  }),
  Schema.Struct({
    op: Schema.Literal("show"),
    id,
    version: Schema.NonEmptyString,
    expected: Schema.NonEmptyString,
  }),
  Schema.Struct({ op: Schema.Literal("remove"), id, expected: Schema.optionalKey(Expected) }),
]);

export type CanvasOp = typeof CanvasOp.Type;

interface VersionLike {
  readonly id: string;
  readonly parent?: string | undefined;
  readonly value: { readonly kind: string };
}

interface BookLike {
  readonly canvas?: PlanningCanvas | undefined;
  readonly current?: string | undefined;
  readonly versions: ReadonlyArray<VersionLike>;
}

export const MAIN_ROW = "main";

export const ROW_STEP = 440;

export interface CanvasRefusal {
  readonly conflict: boolean;
  readonly message: string;
}

const isBoard = (versions: ReadonlyArray<VersionLike>, version: string) =>
  versions.some((v) => v.id === version && v.value.kind === "board");

export function workingRow(book: BookLike): string | undefined {
  const seen = new Set<string>();
  let next = book.current;

  while (next !== undefined && !seen.has(next)) {
    seen.add(next);
    const version = book.versions.find((entry) => entry.id === next);

    if (version === undefined) return undefined;

    if (version.value.kind === "board") return version.id;

    next = version.parent;
  }

  return undefined;
}

export function canvasOf(book: BookLike): PlanningCanvas {
  if (book.canvas !== undefined) return book.canvas;
  const current = book.versions.find((v) => v.id === book.current && v.value.kind === "board");
  const shown = current ?? book.versions.findLast((v) => v.value.kind === "board");

  return {
    items:
      shown !== undefined ? [{ id: MAIN_ROW, kind: "row", x: 0, y: 0, version: shown.id }] : [],
  };
}

export const rowsOf = (canvas: PlanningCanvas): CanvasRow[] =>
  canvas.items.filter((item): item is CanvasRow => item.kind === "row");

const sameItem = Schema.toEquivalence(CanvasItem);

function matches(target: CanvasItem | undefined, expected: Expected): boolean {
  return "absent" in expected
    ? target === undefined
    : target !== undefined && (target.rev ?? 0) === expected.rev;
}

function applyOne(
  items: ReadonlyArray<CanvasItem>,
  op: CanvasOp,
  versions: ReadonlyArray<VersionLike>,
  stamp: number | undefined,
): Result.Result<ReadonlyArray<CanvasItem>, CanvasRefusal> {
  const itemId = "item" in op ? op.item.id : op.id;
  const index = items.findIndex((item) => item.id === itemId);
  const target = items[index];

  const stamped = <T extends CanvasItem>(item: T): T =>
    stamp === undefined ? item : { ...item, rev: stamp };

  const expected = op.op === "add" || op.op === "show" ? undefined : op.expected;

  if (expected !== undefined && !matches(target, expected))
    return Result.fail({ conflict: true, message: "That item changed on the board." });

  switch (op.op) {
    case "add": {
      if (target !== undefined) return Result.succeed(items);

      if (op.item.kind === "row" && !isBoard(versions, op.item.version))
        return Result.fail({
          conflict: true,
          message: "That storyboard version is not available.",
        });

      return Result.succeed([...items, stamped(op.item)]);
    }

    case "put": {
      if (op.item.kind === "row" || target?.kind === "row")
        return Result.fail({ conflict: false, message: "Cannot put a storyboard row." });

      if (target === undefined)
        return Result.succeed(items.toSpliced(op.index ?? items.length, 0, stamped(op.item)));

      if (target.kind !== op.item.kind)
        return Result.fail({ conflict: false, message: "Cannot change an item's kind." });

      const next = Math.min(op.index ?? index, items.length - 1);

      if (next !== index)
        return Result.succeed(items.toSpliced(index, 1).toSpliced(next, 0, stamped(op.item)));

      return Result.succeed(
        sameItem({ ...target, rev: 0 }, { ...op.item, rev: 0 })
          ? items
          : items.with(index, stamped(op.item)),
      );
    }

    case "move":
      return Result.succeed(
        target === undefined || (target.x === op.x && target.y === op.y)
          ? items
          : items.with(index, stamped({ ...target, x: op.x, y: op.y })),
      );
    case "write":
      return Result.succeed(
        target?.kind !== "note" || target.text === op.text
          ? items
          : items.with(index, stamped({ ...target, text: op.text })),
      );
    case "show": {
      if (target?.kind !== "row")
        return Result.fail({ conflict: true, message: "That storyboard row was removed." });

      if (target.version === op.version) return Result.succeed(items);

      if (target.version !== op.expected)
        return Result.fail({ conflict: true, message: "That row changed elsewhere." });

      if (!isBoard(versions, op.version))
        return Result.fail({
          conflict: true,
          message: "That storyboard version is not available.",
        });

      return Result.succeed(items.with(index, stamped({ ...target, version: op.version })));
    }

    case "remove":
      return Result.succeed(target === undefined ? items : items.toSpliced(index, 1));
  }
}

export function applyCanvasOps(
  canvas: PlanningCanvas,
  ops: ReadonlyArray<CanvasOp>,
  versions: ReadonlyArray<VersionLike>,
  stamp?: number,
): Result.Result<PlanningCanvas, CanvasRefusal> {
  let items: ReadonlyArray<CanvasItem> = canvas.items;

  for (const op of ops) {
    const next = applyOne(items, op, versions, stamp);

    if (Result.isFailure(next)) return Result.fail(next.failure);
    items = next.success;
  }

  if (items.length > MAX_CANVAS_ITEMS)
    return Result.fail({
      conflict: false,
      message: `A canvas holds at most ${MAX_CANVAS_ITEMS} items.`,
    });

  return Result.succeed(items === canvas.items ? canvas : { ...canvas, items });
}

export function advanceRows(canvas: PlanningCanvas, from: string, to: string): PlanningCanvas {
  if (!canvas.items.some((item) => item.kind === "row" && item.version === from)) return canvas;

  return {
    ...canvas,
    items: canvas.items.map((item) =>
      item.kind === "row" && item.version === from ? { ...item, version: to } : item,
    ),
  };
}

export function derivedRows(
  canvas: PlanningCanvas,
  versions: ReadonlyArray<{ readonly id: string }>,
): Array<{ readonly id: string; readonly version: string }> {
  const taken = new Set(canvas.items.map((item) => item.id));

  return versions.map(({ id: version }) => {
    const base = `row-${slugify(version)}`;
    let rowId = base;
    let n = 2;

    while (taken.has(rowId)) {
      rowId = `${base}-${n}`;
      n += 1;
    }

    taken.add(rowId);

    return { id: rowId, version };
  });
}

export function placeRows(
  canvas: PlanningCanvas,
  rows: ReadonlyArray<{ readonly id: string; readonly version: string }>,
  stamp?: number,
): PlanningCanvas {
  const shown = new Set(rowsOf(canvas).map((row) => row.version));
  const taken = new Set(canvas.items.map((item) => item.id));
  const room = Math.max(0, MAX_CANVAS_ITEMS - canvas.items.length);
  const fresh: Array<{ readonly id: string; readonly version: string }> = [];

  for (const row of rows) {
    if (fresh.length >= room) break;

    if (shown.has(row.version) || taken.has(row.id)) continue;

    shown.add(row.version);
    taken.add(row.id);
    fresh.push(row);
  }

  if (fresh.length === 0) return canvas;
  const lowest = canvas.items.reduce((y, item) => Math.max(y, item.y + ROW_STEP), 0);

  return {
    ...canvas,
    items: [
      ...canvas.items,
      ...fresh.map((row, i) => ({
        id: row.id,
        kind: "row" as const,
        x: 0,
        y: lowest + i * ROW_STEP,
        version: row.version,
        ...(stamp !== undefined && { rev: stamp }),
      })),
    ],
  };
}

function lineage(versions: ReadonlyArray<VersionLike>, leaf: string) {
  const seen = new Set<string>();

  for (let next: string | undefined = leaf; next !== undefined && !seen.has(next);) {
    seen.add(next);
    next = versions.find((v) => v.id === next)?.parent;
  }

  return seen;
}

export function rowOf(
  canvas: PlanningCanvas,
  versions: ReadonlyArray<VersionLike>,
  request: { readonly row?: string | undefined; readonly base?: string | undefined },
): Option.Option<CanvasRow> {
  const rows = rowsOf(canvas);
  const named = rows.find((row) => row.id === request.row);

  if (named !== undefined || request.row !== undefined) return Option.fromUndefinedOr(named);
  const base = request.base;

  if (base === undefined) return Option.none();

  return Option.fromUndefinedOr(rows.find((row) => lineage(versions, row.version).has(base)));
}
