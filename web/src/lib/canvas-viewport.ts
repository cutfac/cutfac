import { Option, Schema } from "effect";

/** Cut descriptions hide below 65% zoom, so a row opens at least this readable. */
export const READABLE_ZOOM = 0.66;

const MAX_FRAME_ZOOM = 1.1;

const FRAME_PADDING = 24;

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
export function frameRow(row: CanvasBox, pane: PaneSize): CanvasViewport {
  const fit = Math.min(
    row.width > 0 ? (pane.width - FRAME_PADDING * 2) / row.width : Infinity,
    row.height > 0 ? (pane.height - FRAME_PADDING * 2) / row.height : Infinity,
  );

  const zoom = clamp(fit, READABLE_ZOOM, MAX_FRAME_ZOOM);

  const x = place(row.x, row.width * zoom, pane.width, zoom);
  const y = place(row.y, row.height * zoom, pane.height, zoom);

  return { x, y, zoom };
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function place(origin: number, scaled: number, extent: number, zoom: number) {
  const centered = (extent - scaled) / 2;
  const offset = scaled > extent - FRAME_PADDING * 2 + 0.5 ? FRAME_PADDING : centered;

  return offset - origin * zoom;
}
