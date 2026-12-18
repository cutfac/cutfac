import { ROW_STEP, type CanvasItem } from "../../../../src/core/planningCanvas.ts";

export type CanvasNote = Extract<CanvasItem, { kind: "note" }>;

export type CanvasCut = Extract<CanvasItem, { kind: "cut" }>;

export type CanvasReference = Extract<CanvasItem, { kind: "reference" }>;

export type CanvasFreeItem = CanvasNote | CanvasCut | CanvasReference;

export interface Place {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Rect extends Place {
  readonly width: number;
  readonly height: number;
}

export type RowPlace = Place & { readonly id: string };

export const CUT_WIDTH = 266;

export const CUT_HEIGHT = 312;

export const CUT_GAP = 36;

export const ROW_PAD = 16;

export const ROW_HEADER = 64;

export const NOTE_WIDTH = 240;

export const NOTE_HEIGHT = 176;

export const REFERENCE_WIDTH = 220;

export const REFERENCE_HEIGHT = 176;

export type FreeKind = "note" | "cut" | "reference";

export function itemSize(kind: FreeKind): Size {
  switch (kind) {
    case "note":
      return { width: NOTE_WIDTH, height: NOTE_HEIGHT };
    case "cut":
      return { width: CUT_WIDTH, height: CUT_HEIGHT };
    case "reference":
      return { width: REFERENCE_WIDTH, height: REFERENCE_HEIGHT };
  }
}

export function rowSize(count: number): Size {
  const slots = Math.max(1, count);

  return {
    width: ROW_PAD * 2 + slots * CUT_WIDTH + Math.max(0, slots - 1) * CUT_GAP,
    height: ROW_HEADER + CUT_HEIGHT + ROW_PAD,
  };
}

export function cutPosition(index: number): Place {
  return { x: ROW_PAD + index * (CUT_WIDTH + CUT_GAP), y: ROW_HEADER };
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
