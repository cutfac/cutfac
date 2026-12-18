import {
  CUT_GAP,
  CUT_HEIGHT,
  CUT_WIDTH,
  cutPosition,
  freeItemSize,
  NOTE_HEIGHT,
  NOTE_WIDTH,
  REFERENCE_HEIGHT,
  REFERENCE_WIDTH,
  ROW_HEADER,
  ROW_PAD,
  rowSize,
  type Size,
} from "../../../../src/core/canvasLayout.ts";
import { ROW_STEP, type CanvasItem } from "../../../../src/core/planningCanvas.ts";

export {
  CUT_GAP,
  CUT_HEIGHT,
  CUT_WIDTH,
  cutPosition,
  NOTE_HEIGHT,
  NOTE_WIDTH,
  REFERENCE_HEIGHT,
  REFERENCE_WIDTH,
  ROW_HEADER,
  ROW_PAD,
  rowSize,
  type Size,
};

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

export type RowPlace = Place & { readonly id: string };

export type FreeKind = "note" | "cut" | "reference";

export function defaultItemSize(kind: FreeKind): Size {
  switch (kind) {
    case "note":
      return { width: NOTE_WIDTH, height: NOTE_HEIGHT };
    case "cut":
      return { width: CUT_WIDTH, height: CUT_HEIGHT };
    case "reference":
      return { width: REFERENCE_WIDTH, height: REFERENCE_HEIGHT };
  }
}

export function itemSize(item: CanvasFreeItem): Size {
  return freeItemSize(item);
}

export interface CanvasMoveInput {
  readonly pan: boolean;
  readonly comparing: boolean;
  readonly editing: boolean;
  readonly previewing: boolean;
  readonly planLocked: boolean;
}

export interface CanvasMoves {
  readonly layoutLocked: boolean;
  readonly row: boolean;
  readonly free: boolean;
  readonly cut: boolean;
}

export function canvasMoves({
  pan,
  comparing,
  editing,
  previewing,
  planLocked,
}: CanvasMoveInput): CanvasMoves {
  const layoutLocked = pan || comparing || editing || previewing;

  return {
    layoutLocked,
    row: !layoutLocked,
    free: !layoutLocked,
    cut: !layoutLocked && !planLocked,
  };
}

export interface CanvasBox extends Rect {
  readonly id: string;
  readonly kind: FreeKind | "row";
}

export interface ActiveRowSelection {
  readonly id: string | undefined;
  readonly x: number;
  readonly y: number;
  readonly count: number;
}

export interface MarqueeResult {
  readonly items: readonly string[];
  readonly fullRow: boolean;
}

const contains = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

const centerInside = (area: Rect, box: Rect) => {
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;

  return x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height;
};

export function marqueeSelection(
  area: Rect,
  boxes: readonly CanvasBox[],
  active: ActiveRowSelection | undefined,
): MarqueeResult {
  let fullRow = false;

  if (active?.id !== undefined) {
    const size = rowSize(active.count);

    fullRow = contains(area, { x: active.x, y: active.y, ...size });
  }

  const items = boxes.flatMap((box) => {
    if (box.kind === "row") return contains(area, box) ? [box.id] : [];

    return centerInside(area, box) ? [box.id] : [];
  });

  return { items, fullRow };
}

export function insideRow(origin: Place, count: number, point: Place): boolean {
  const size = rowSize(count);

  return (
    point.x >= origin.x &&
    point.x <= origin.x + size.width &&
    point.y >= origin.y &&
    point.y <= origin.y + size.height
  );
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const slotStep = CUT_WIDTH + CUT_GAP;

export function reorderIndex(point: Place, origin: Place, count: number): number {
  if (count <= 1) return 0;
  const relative = point.x - origin.x - ROW_PAD;

  return clamp(Math.round((relative - CUT_WIDTH / 2) / slotStep), 0, count - 1);
}

export function insertIndex(point: Place, origin: Place, count: number): number {
  const relative = point.x - origin.x - ROW_PAD;

  return clamp(Math.ceil((relative - CUT_WIDTH / 2) / slotStep), 0, count);
}

export function moveShot<T>(shots: readonly T[], from: number, to: number): T[] {
  const shot = shots[from];

  if (shot === undefined) return [...shots];
  const rest = shots.toSpliced(from, 1);

  return rest.toSpliced(clamp(to, 0, rest.length), 0, shot);
}

export function insertShot<T>(shots: readonly T[], index: number, shot: T): T[] {
  return shots.toSpliced(clamp(index, 0, shots.length), 0, shot);
}

export function temporaryRowPlace(items: ReadonlyArray<Place>): Place {
  const top = items.reduce((y, item) => Math.min(y, item.y), 0);

  return { x: 0, y: top - ROW_STEP };
}

export function belowPlace(items: ReadonlyArray<Place>, row: Place): Place {
  const lowest = items.reduce((y, item) => Math.max(y, item.y + ROW_STEP), 0);

  return { x: row.x, y: lowest };
}

export function viewportCenter(
  viewport: { readonly x: number; readonly y: number; readonly zoom: number },
  width: number,
  height: number,
  size: Size,
): Place {
  return {
    x: (width / 2 - viewport.x) / viewport.zoom - size.width / 2,
    y: (height / 2 - viewport.y) / viewport.zoom - size.height / 2,
  };
}

function intersects(place: Place, size: Size, rect: Rect, gap: number) {
  return (
    place.x < rect.x + rect.width + gap &&
    place.x + size.width + gap > rect.x &&
    place.y < rect.y + rect.height + gap &&
    place.y + size.height + gap > rect.y
  );
}

function placeFree(place: Place, size: Size, occupied: ReadonlyArray<Rect>, gap: number): boolean {
  return occupied.every((rect) => !intersects(place, size, rect, gap));
}

export function placeFreeItem(
  viewport: { readonly x: number; readonly y: number; readonly zoom: number },
  viewportSize: Size,
  size: Size,
  occupied: ReadonlyArray<Rect>,
  gap = 24,
): Place {
  const center = viewportCenter(viewport, viewportSize.width, viewportSize.height, size);
  const base = { x: Math.round(center.x), y: Math.round(center.y) };
  const candidates: Place[] = [base];

  const column = occupied.filter(
    (rect) => rect.x < base.x + size.width + gap && rect.x + rect.width + gap > base.x,
  );

  if (column.length > 0) {
    const bottom = Math.max(...column.map((rect) => rect.y + rect.height));
    const top = Math.min(...column.map((rect) => rect.y));

    candidates.push({ x: base.x, y: bottom + gap });
    candidates.push({ x: base.x, y: top - gap - size.height });
  }

  const row = occupied.filter(
    (rect) => rect.y < base.y + size.height + gap && rect.y + rect.height + gap > base.y,
  );

  if (row.length > 0) {
    const right = Math.max(...row.map((rect) => rect.x + rect.width));
    const left = Math.min(...row.map((rect) => rect.x));

    candidates.push({ x: right + gap, y: base.y });
    candidates.push({ x: left - gap - size.width, y: base.y });
  }

  const stepX = size.width + gap;
  const stepY = size.height + gap;

  for (let ring = 1; ring <= 12; ring++) {
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dy = -ring; dy <= ring; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        candidates.push({ x: base.x + dx * stepX, y: base.y + dy * stepY });
      }
    }
  }

  let best: Place | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const candidate of candidates) {
    if (!placeFree(candidate, size, occupied, gap)) continue;
    const distance = (candidate.x - base.x) ** 2 + (candidate.y - base.y) ** 2;

    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }

  if (best !== undefined) return best;
  const lowest = occupied.reduce((y, rect) => Math.max(y, rect.y + rect.height), 0);

  return { x: base.x, y: lowest + gap };
}
