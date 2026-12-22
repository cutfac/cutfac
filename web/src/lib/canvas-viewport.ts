import { Option, Schema } from "effect";

/** Cut descriptions hide below 65% zoom, so a row opens at least this readable. */
export const READABLE_ZOOM = 0.66;

/**
 * Initial open may shrink to fit a whole row, staying at compact card text down to the zoom
 * where story-shot hides details as tiny.
 */
export const INITIAL_FIT_MIN_ZOOM = 0.28;

const MAX_FRAME_ZOOM = 1.1;

const FRAME_PADDING = 24;

/** Space the canvas bottom toolbar occupies, kept clear when framing rows, as manual fit does. */
export const BOTTOM_TOOLBAR_CLEARANCE = 72;

const OVERFLOW_TOLERANCE = 0.5;

const REVEAL_BODY_WIDTH = 266;

const VIEWPORTS_KEY = "cutfac.canvasViewports";

export const CanvasViewport = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  zoom: Schema.Finite.check(Schema.isGreaterThan(0)),
});

export type CanvasViewport = typeof CanvasViewport.Type;

export const StoredViewports = Schema.Record(Schema.String, CanvasViewport);

export type StoredViewports = typeof StoredViewports.Type;

export interface ViewportScope {
  readonly root: string;
  readonly itemId: string;
  readonly created: string | undefined;
}

/** Session-storage key for the canvas viewports remembered in one workspace. */
export const viewportsKey = (root: string) => `${VIEWPORTS_KEY}.${root}`;

const entryKey = (itemId: string, created: string | undefined) =>
  JSON.stringify([created ?? "", itemId]);

export const viewportScopeKey = (scope: ViewportScope) =>
  JSON.stringify([scope.root, scope.created ?? "", scope.itemId]);

const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(StoredViewports));

/** The viewports stored for one workspace; nothing when absent or unreadable. */
export function decodeViewports(json: string | null): Readonly<Record<string, CanvasViewport>> {
  return Option.getOrElse(Option.flatMap(Option.fromNullishOr(json), decodeStored), () => ({}));
}

export function viewportIn(json: string | null, scope: ViewportScope): CanvasViewport | undefined {
  return decodeViewports(json)[entryKey(scope.itemId, scope.created)];
}

export function withViewport(
  json: string | null,
  scope: ViewportScope,
  viewport: CanvasViewport,
): string {
  return JSON.stringify({
    ...decodeViewports(json),
    [entryKey(scope.itemId, scope.created)]: viewport,
  });
}

export interface CanvasBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PaneSize {
  readonly width: number;
  readonly height: number;
}

export type CanvasOpening =
  | { readonly kind: "remembered"; readonly viewport: CanvasViewport }
  | { readonly kind: "row"; readonly node: string }
  | { readonly kind: "fit" };

export interface OpeningInput {
  readonly historyRow?: string | undefined;
  readonly remembered: CanvasViewport | undefined;
  readonly focused: string | undefined;
  readonly entry: string | undefined;
}

/** How a canvas opens: a requested row, else the viewport last left at, else the entry row, else all. */
export function canvasOpening({
  historyRow,
  remembered,
  focused,
  entry,
}: OpeningInput): CanvasOpening {
  const requested = historyRow ?? focused;

  if (requested !== undefined) return { kind: "row", node: requested };

  if (remembered !== undefined) return { kind: "remembered", viewport: remembered };

  if (entry !== undefined) return { kind: "row", node: entry };

  return { kind: "fit" };
}

/** A row framed at a readable zoom, with its left edge and header in view when it overflows. */
export function frameRow(
  row: CanvasBox,
  pane: PaneSize,
  minZoom = READABLE_ZOOM,
  maxZoom = MAX_FRAME_ZOOM,
): CanvasViewport {
  const fit = Math.min(
    row.width > 0 ? (pane.width - FRAME_PADDING * 2) / row.width : Infinity,
    row.height > 0
      ? (pane.height - FRAME_PADDING - BOTTOM_TOOLBAR_CLEARANCE) / row.height
      : Infinity,
  );

  const zoom = clamp(fit, minZoom, maxZoom);

  const x = place(row.x, row.width * zoom, pane.width, zoom);

  const y = place(
    row.y,
    row.height * zoom,
    pane.height,
    zoom,
    FRAME_PADDING,
    BOTTOM_TOOLBAR_CLEARANCE,
  );

  return { x, y, zoom };
}

/** Several rows framed together, such as an existing row and a new one derived from it. */
export function frameRows(
  rows: readonly CanvasBox[],
  pane: PaneSize,
  minZoom = INITIAL_FIT_MIN_ZOOM,
  maxZoom = MAX_FRAME_ZOOM,
): CanvasViewport {
  const first = rows[0];

  if (first === undefined)
    return frameRow({ x: 0, y: 0, width: 0, height: 0 }, pane, minZoom, maxZoom);

  const x = Math.min(...rows.map((row) => row.x));
  const y = Math.min(...rows.map((row) => row.y));

  return frameRow(
    {
      x,
      y,
      width: Math.max(...rows.map((row) => row.x + row.width)) - x,
      height: Math.max(...rows.map((row) => row.y + row.height)) - y,
    },
    pane,
    minZoom,
    maxZoom,
  );
}

/** Whether a row's header and leading body are inside the pane at this viewport. */
function revealsRow(row: CanvasBox, viewport: CanvasViewport, pane: PaneSize) {
  const left = row.x * viewport.zoom + viewport.x;
  const top = row.y * viewport.zoom + viewport.y;

  return (
    left >= -OVERFLOW_TOLERANCE &&
    top >= -OVERFLOW_TOLERANCE &&
    left + Math.min(row.width, REVEAL_BODY_WIDTH) * viewport.zoom <=
      pane.width + OVERFLOW_TOLERANCE &&
    top + row.height * viewport.zoom <= pane.height - BOTTOM_TOOLBAR_CLEARANCE + OVERFLOW_TOLERANCE
  );
}

/** Frames companions with the targets only when that keeps every target in view. */
export function frameRowsWithCompanion(
  companions: readonly CanvasBox[],
  targets: readonly CanvasBox[],
  pane: PaneSize,
  minZoom = INITIAL_FIT_MIN_ZOOM,
  maxZoom = MAX_FRAME_ZOOM,
): CanvasViewport {
  if (companions.length > 0 && targets.length > 0) {
    const combined = frameRows([...companions, ...targets], pane, minZoom, maxZoom);

    if (targets.every((target) => revealsRow(target, combined, pane))) return combined;
  }

  if (targets.length === 0) return frameRows(companions, pane, minZoom, maxZoom);

  const all = frameRows(targets, pane, minZoom, maxZoom);

  if (targets.every((target) => revealsRow(target, all, pane))) return all;

  for (let count = targets.length - 1; count >= 1; count -= 1) {
    const group = targets.slice(-count);
    const viewport = frameRows(group, pane, minZoom, maxZoom);

    if (group.every((target) => revealsRow(target, viewport, pane))) return viewport;
  }

  return frameRows(targets.slice(-1), pane, minZoom, maxZoom);
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function place(
  origin: number,
  scaled: number,
  extent: number,
  zoom: number,
  start = FRAME_PADDING,
  end = FRAME_PADDING,
) {
  const usable = extent - start - end;
  const centered = start + (usable - scaled) / 2;
  const offset = scaled > usable + 0.5 ? start : centered;

  return offset - origin * zoom;
}
