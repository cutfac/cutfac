import { isFigure } from "./canvasFigure.ts";
import { freeItemSize, rowSize, type Size } from "./canvasLayout.ts";
import { storedFigureBounds } from "./figureAdapt.ts";
import {
  MAX_CANVAS_ITEMS,
  ROW_STEP,
  rowsOf,
  type CanvasItem,
  type PlanningCanvas,
} from "./planningCanvas.ts";

export type CanvasNote = Extract<CanvasItem, { kind: "note" }>;

export type CanvasCut = Extract<CanvasItem, { kind: "cut" }>;

export type CanvasReference = Extract<CanvasItem, { kind: "reference" }>;

export type CanvasFreeItem = CanvasNote | CanvasCut | CanvasReference;

export interface Place {
  readonly x: number;
  readonly y: number;
}

export interface Rect extends Place {
  readonly width: number;
  readonly height: number;
}

interface ItemSize extends Size {
  readonly boundsOrigin?: Place;
}

export interface SizedItem extends Place, ItemSize {
  readonly id: string;
}

export const DUPLICATE_GAP = ROW_STEP - rowSize(1).height;

export interface DuplicateMove extends Place {
  readonly id: string;
}

export interface DuplicatePlacement {
  readonly place: Place;
  readonly moves: ReadonlyArray<DuplicateMove>;
}

export interface StackPlacement {
  readonly places: ReadonlyArray<Place>;
  readonly moves: ReadonlyArray<DuplicateMove>;
}

export function itemSize(item: Exclude<CanvasItem, { kind: "row" }>): ItemSize {
  if (item.kind !== "arrow" && item.kind !== "line") return freeItemSize(item);
  const { x, y, w, h } = storedFigureBounds(item);

  return { width: w, height: h, boundsOrigin: { x, y } };
}

export function temporaryRowPlace(items: ReadonlyArray<Place | CanvasItem>): Place {
  const top = items.reduce((y, item) => {
    const bounds = "kind" in item && isFigure(item) ? storedFigureBounds(item) : item;

    return Math.min(y, bounds.y);
  }, 0);

  return { x: 0, y: top - ROW_STEP };
}

export function stackBelow(
  items: ReadonlyArray<SizedItem>,
  source: SizedItem,
  sizes: ReadonlyArray<Size>,
): StackPlacement {
  const places: Place[] = [];
  let next = source.y + source.height + DUPLICATE_GAP;

  for (const size of sizes) {
    places.push({ x: source.x, y: next });
    next += size.height + DUPLICATE_GAP;
  }

  const first = places[0];

  if (first === undefined) return { places, moves: [] };
  const shift = next - first.y;

  const moves = items.flatMap((item) => {
    if (item.id === source.id) return [];

    const { x, y } = item.boundsOrigin ?? item;
    const inBand = sizes.some((size) => x < source.x + size.width && x + item.width > source.x);

    return inBand && y + item.height > first.y
      ? [{ id: item.id, x: item.x, y: item.y + Math.max(shift, next - y) }]
      : [];
  });

  return { places, moves };
}

export function duplicatePlace(
  items: ReadonlyArray<SizedItem>,
  source: SizedItem,
): DuplicatePlacement {
  const { places, moves } = stackBelow(items, source, [source]);

  return { place: places[0]!, moves };
}

function sizedItems(canvas: PlanningCanvas, shotsOf: (version: string) => number): SizedItem[] {
  return canvas.items.map((item) =>
    item.kind === "row"
      ? { id: item.id, x: item.x, y: item.y, ...rowSize(shotsOf(item.version)) }
      : { id: item.id, x: item.x, y: item.y, ...itemSize(item) },
  );
}

export function placeAlternatives(
  canvas: PlanningCanvas,
  sourceVersion: string,
  rows: ReadonlyArray<{ readonly id: string; readonly version: string }>,
  shotsOf: (version: string) => number,
  stamp?: number,
): PlanningCanvas {
  const existing = rowsOf(canvas);
  const source = existing.find((row) => row.version === sourceVersion);
  const shown = new Set(existing.map((row) => row.version));
  const taken = new Set(canvas.items.map((item) => item.id));
  const room = Math.max(0, MAX_CANVAS_ITEMS - canvas.items.length);
  const fresh: Array<{ readonly id: string; readonly version: string }> = [];

  for (const row of rows) {
    if (fresh.length >= room) break;

    if (row.version === sourceVersion || shown.has(row.version) || taken.has(row.id)) continue;

    shown.add(row.version);
    taken.add(row.id);
    fresh.push(row);
  }

  if (fresh.length === 0) return canvas;

  const sized = sizedItems(canvas, shotsOf);

  const origin: SizedItem = (source === undefined
    ? undefined
    : sized.find((item) => item.id === source.id)) ?? {
    id: "",
    ...temporaryRowPlace(canvas.items),
    ...rowSize(shotsOf(sourceVersion)),
  };

  const { places, moves } = stackBelow(
    sized,
    origin,
    fresh.map((row) => rowSize(shotsOf(row.version))),
  );

  const moved = new Map(moves.map((move) => [move.id, move]));

  const stamped = <T extends CanvasItem>(item: T): T =>
    stamp === undefined ? item : { ...item, rev: stamp };

  return {
    ...canvas,
    items: [
      ...canvas.items.map((item) => {
        const move = moved.get(item.id);

        return move === undefined ? item : { ...item, x: move.x, y: move.y };
      }),
      ...fresh.flatMap((row, i) => {
        const place = places[i];

        return place === undefined
          ? []
          : [
              stamped({
                id: row.id,
                kind: "row" as const,
                x: place.x,
                y: place.y,
                version: row.version,
              }),
            ];
      }),
    ],
  };
}
