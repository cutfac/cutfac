import type { FigureKind } from "../../../../src/core/canvasFigure.ts";
import {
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
} from "../../../../src/core/canvasLayout.ts";
import type { Place, Rect, SizedItem } from "../../../../src/core/canvasPlace.ts";
import { figureIntersectsRect } from "../../../../src/core/figureGeometry.ts";
import type { BindLookup, FigureGeom } from "../../../../src/core/figureModel.ts";
import { figureMeasure } from "./figures/figure-text.ts";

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

export {
  DUPLICATE_GAP,
  duplicatePlace,
  itemSize,
  type CanvasCut,
  type CanvasFreeItem,
  type CanvasNote,
  type CanvasReference,
  type DuplicateMove,
  type DuplicatePlacement,
  type Place,
  type Rect,
  type SizedItem,
  temporaryRowPlace,
} from "../../../../src/core/canvasPlace.ts";

export type RowPlace = Place & { readonly id: string };

export const NOTE_FONT = 14;

export const NOTE_MIN_SCREEN_FONT = 11;

export const NOTE_LABEL_FONT = 12;

export const NOTE_LABEL_MIN_SCREEN_FONT = 10;

export const ROW_TITLE_FONT = 14;

export const ROW_TITLE_MIN_SCREEN_FONT = 12;

export const MAX_READABLE_FONT = 40;

export function readableFontSize(zoom: number, base: number, minScreen: number): number {
  if (!(zoom > 0)) return base;

  return Math.min(MAX_READABLE_FONT, Math.max(base, minScreen / zoom));
}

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
  /** Row header buttons stay clickable while the layout is locked, except under the hand tool. */
  readonly rowActions: boolean;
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
    rowActions: !pan,
  };
}

export type CanvasBox = SizedItem &
  (
    | { readonly kind: FreeKind | "row" }
    | { readonly kind: FigureKind; readonly figure: FigureGeom; readonly lookup: BindLookup }
  );

export interface ActiveRowSelection {
  readonly id: string | undefined;
  readonly x: number;
  readonly y: number;
  readonly count: number;
}

export function occupiedBoxes(
  boxes: readonly CanvasBox[],
  active: ActiveRowSelection,
): readonly Rect[] {
  return active.id === undefined
    ? [...boxes, { x: active.x, y: active.y, ...rowSize(active.count) }]
    : boxes;
}

export function canvasBounds(items: readonly Rect[], nodes?: Rect): Rect {
  const boxes = nodes?.width && nodes.height ? [nodes, ...items] : items;

  if (!boxes.length) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));

  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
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

  const rect = { x: area.x, y: area.y, w: area.width, h: area.height };

  const items = boxes.flatMap((box) => {
    if (box.kind === "row") return contains(area, box) ? [box.id] : [];

    if ("figure" in box)
      return figureIntersectsRect(box.figure, rect, box.lookup, figureMeasure) ? [box.id] : [];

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

export function reconcileLooseDrop<T extends { readonly id?: string }>(
  shots: readonly T[],
  insertedId: string,
  looseId: string,
  items: readonly { readonly id: string }[] | undefined,
) {
  // A lost acknowledgement can make the guarded retry conflict after a successful transfer.
  if (items && !items.some((entry) => entry.id === looseId)) return { kind: "confirmed" } as const;
  const index = shots.findIndex((entry) => entry.id === insertedId);

  return index < 0
    ? ({ kind: "refresh" } as const)
    : ({ kind: "withdraw", shots: shots.toSpliced(index, 1) } as const);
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

export function visibleRect(
  viewport: { readonly x: number; readonly y: number; readonly zoom: number },
  viewportSize: Size,
): Rect {
  const zoom = viewport.zoom > 0 ? viewport.zoom : 1;

  return {
    x: -viewport.x / zoom,
    y: -viewport.y / zoom,
    width: viewportSize.width / zoom,
    height: viewportSize.height / zoom,
  };
}

export interface MovedFrameItem {
  readonly id: string;
  readonly before: Rect;
  readonly after: Rect;
}

export interface DuplicateFrameInput {
  readonly source: Rect;
  readonly copy: Rect;
  readonly moved: readonly MovedFrameItem[];
  readonly visible: Rect;
  readonly viewport: Size;
  readonly zoom: number;
  readonly minZoom: number;
}

export interface DuplicateFrame {
  readonly bounds: Rect;
  readonly minZoom: number;
  readonly maxZoom: number;
}

function unionRect(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);

  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

const centerDistance = (a: Rect, b: Rect) => {
  const dx = a.x + a.width / 2 - (b.x + b.width / 2);
  const dy = a.y + a.height / 2 - (b.y + b.height / 2);

  return dx * dx + dy * dy;
};

function boundsFitZoom(bounds: Rect, viewport: Size): number {
  if (viewport.width <= 0 || viewport.height <= 0) return Number.POSITIVE_INFINITY;

  if (bounds.width <= 0 || bounds.height <= 0) return Number.POSITIVE_INFINITY;

  return Math.min(viewport.width / bounds.width, viewport.height / bounds.height);
}

export function duplicateFrame({
  source,
  copy,
  moved,
  visible,
  viewport,
  zoom,
  minZoom,
}: DuplicateFrameInput): DuplicateFrame {
  const ceiling = zoom > 0 ? zoom : minZoom;
  const floor = Math.min(minZoom, ceiling);
  const base = unionRect(source, copy);

  const visibleMoved = moved
    .filter((item) => centerInside(visible, item.before))
    .toSorted(
      (a, b) =>
        centerDistance(a.after, copy) - centerDistance(b.after, copy) || a.id.localeCompare(b.id),
    );

  const union = visibleMoved.reduce((bounds, item) => unionRect(bounds, item.after), base);

  if (boundsFitZoom(union, viewport) >= floor)
    return { bounds: union, minZoom: floor, maxZoom: ceiling };

  let bounds = base;

  for (const item of visibleMoved) {
    const next = unionRect(bounds, item.after);

    if (boundsFitZoom(next, viewport) < floor) continue;
    bounds = next;
  }

  return { bounds, minZoom: floor, maxZoom: ceiling };
}

export function newItemsToFrame(
  seen: ReadonlySet<string>,
  items: ReadonlyArray<SizedItem>,
  visible: Rect,
): string[] {
  return items.flatMap((item) =>
    !seen.has(item.id) && !centerInside(visible, item) ? [item.id] : [],
  );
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

function roundIntoView(place: Place, size: Size, visible: Rect): Place {
  const minX = Math.ceil(Math.min(visible.x, visible.x + visible.width - size.width));
  const maxX = Math.floor(Math.max(visible.x, visible.x + visible.width - size.width));
  const minY = Math.ceil(Math.min(visible.y, visible.y + visible.height - size.height));
  const maxY = Math.floor(Math.max(visible.y, visible.y + visible.height - size.height));

  return {
    x: clamp(Math.round(place.x), minX, maxX),
    y: clamp(Math.round(place.y), minY, maxY),
  };
}

function anchorBase(anchor: Place | undefined, size: Size, visible: Rect): Place | undefined {
  if (
    anchor === undefined ||
    anchor.x < visible.x ||
    anchor.x > visible.x + visible.width ||
    anchor.y < visible.y ||
    anchor.y > visible.y + visible.height
  )
    return undefined;

  return roundIntoView(
    { x: anchor.x - size.width / 2, y: anchor.y - size.height / 2 },
    size,
    visible,
  );
}

export function placeFreeItem(
  viewport: { readonly x: number; readonly y: number; readonly zoom: number },
  viewportSize: Size,
  size: Size,
  occupied: ReadonlyArray<Rect>,
  gap = 24,
  anchor?: Place,
): Place {
  const visible = visibleRect(viewport, viewportSize);
  const center = viewportCenter(viewport, viewportSize.width, viewportSize.height, size);

  const centered = { x: Math.round(center.x), y: Math.round(center.y) };
  const base = anchorBase(anchor, size, visible) ?? centered;

  const candidates: Place[] = [base, centered];

  for (const rect of occupied) {
    if (!intersects(visible, visible, rect, 0)) continue;

    candidates.push(
      { x: rect.x + rect.width + gap, y: base.y },
      { x: rect.x - gap - size.width, y: base.y },
      { x: base.x, y: rect.y + rect.height + gap },
      { x: base.x, y: rect.y - gap - size.height },
    );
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

  function pick(list: readonly Place[]): Place | undefined {
    let best: { place: Place; distance: number } | undefined;

    for (const candidate of list) {
      const place = roundIntoView(candidate, size, visible);

      if (!contains(visible, { ...place, ...size })) continue;

      if (!placeFree(place, size, occupied, gap)) continue;
      const distance = (place.x - base.x) ** 2 + (place.y - base.y) ** 2;

      if (best === undefined || distance < best.distance) best = { place, distance };
    }

    return best?.place;
  }

  const found = pick(candidates);

  if (found !== undefined) return found;

  const xs = new Set([Math.ceil(visible.x), Math.floor(visible.x + visible.width - size.width)]);
  const ys = new Set([Math.ceil(visible.y), Math.floor(visible.y + visible.height - size.height)]);

  for (const rect of occupied) {
    if (!intersects(visible, visible, rect, 0)) continue;
    xs.add(Math.floor(rect.x - gap - size.width));
    xs.add(Math.ceil(rect.x + rect.width + gap));
    ys.add(Math.floor(rect.y - gap - size.height));
    ys.add(Math.ceil(rect.y + rect.height + gap));
  }

  return pick([...xs].flatMap((x) => [...ys].map((y) => ({ x, y })))) ?? base;
}
