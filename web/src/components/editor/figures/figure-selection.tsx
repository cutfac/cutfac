import { figureBounds } from "../../../../../src/core/figureGeometry.ts";
import type {
  BindBox,
  BindLookup,
  FigureGeom,
  Guide,
  Point,
  Rect,
  ResolvedConnector,
} from "../../../../../src/core/figureModel.ts";
import type { Measure } from "../../../../../src/core/figureOutline.ts";
import { HANDLE_SIZE, OUTLINE_WIDTH } from "./figure-input.ts";
import { figureOutline } from "./figure-item.tsx";
import { unionBounds } from "./figure-move.ts";
import { handlePoint, handlesFor, type ResizeHandle } from "./figure-resize.ts";

const SMALL = 28;

/** Screen pixels between a text's glyphs and its selection, which its box hugs. */
const TEXT_CLEARANCE = 8;

const CURSORS: Readonly<Record<ResizeHandle, string>> = {
  n: "cursor-ns-resize",
  s: "cursor-ns-resize",
  e: "cursor-ew-resize",
  w: "cursor-ew-resize",
  ne: "cursor-nesw-resize",
  sw: "cursor-nesw-resize",
  nw: "cursor-nwse-resize",
  se: "cursor-nwse-resize",
};

const HANDLE_FILL = "var(--color-background)";

export interface FigureSelectionProps {
  readonly figures: readonly FigureGeom[];
  readonly resolve: (geom: FigureGeom) => ResolvedConnector | undefined;
  readonly lookup: BindLookup;
  readonly measure: Measure;
  /** Screen pixels per space unit. */
  readonly scale: number;
  readonly handles: boolean;
  readonly guides: readonly Guide[];
  readonly highlight: BindBox | undefined;
}

function Handle({
  at,
  scale,
  name,
  id,
  round,
  cursor,
}: {
  readonly at: Point;
  readonly scale: number;
  readonly name: string;
  readonly id: string;
  readonly round: boolean;
  readonly cursor: string;
}) {
  const size = HANDLE_SIZE / scale;
  const hit = size * 1.75;

  return (
    <g>
      <rect
        x={at.x - hit / 2}
        y={at.y - hit / 2}
        width={hit}
        height={hit}
        fill="none"
        pointerEvents="all"
        className={cursor}
        data-figure-ui=""
        data-figure-handle={name}
        data-figure-id={id}
      />
      {round ? (
        <circle
          cx={at.x}
          cy={at.y}
          r={size / 2}
          fill={HANDLE_FILL}
          stroke="var(--selection)"
          strokeWidth={OUTLINE_WIDTH / scale}
          pointerEvents="none"
        />
      ) : (
        <rect
          x={at.x - size / 2}
          y={at.y - size / 2}
          width={size}
          height={size}
          fill={HANDLE_FILL}
          stroke="var(--selection)"
          strokeWidth={OUTLINE_WIDTH / scale}
          pointerEvents="none"
        />
      )}
    </g>
  );
}

function Highlight({ box, scale }: { readonly box: BindBox; readonly scale: number }) {
  const pad = 2 / scale;

  const props = {
    fill: "color-mix(in oklab, var(--selection) 12%, transparent)",
    stroke: "var(--selection)",
    strokeWidth: 2 / scale,
    pointerEvents: "none" as const,
  };

  if (box.outline === "ellipse")
    return (
      <ellipse
        cx={box.x + box.w / 2}
        cy={box.y + box.h / 2}
        rx={box.w / 2 + pad}
        ry={box.h / 2 + pad}
        {...props}
      />
    );

  return (
    <rect
      x={box.x - pad}
      y={box.y - pad}
      width={box.w + 2 * pad}
      height={box.h + 2 * pad}
      rx={box.outline === "roundrect" ? (box.radius ?? 0) + pad : pad}
      {...props}
    />
  );
}

function Connector({
  geom,
  resolved,
  scale,
}: {
  readonly geom: FigureGeom;
  readonly resolved: ResolvedConnector;
  readonly scale: number;
}) {
  const cursor = "cursor-default";

  return (
    <>
      <Handle at={resolved.start} scale={scale} name="start" id={geom.id} round cursor={cursor} />
      <Handle at={resolved.end} scale={scale} name="end" id={geom.id} round cursor={cursor} />
      <Handle
        at={resolved.middle}
        scale={scale * 1.25}
        name="bend"
        id={geom.id}
        round
        cursor={cursor}
      />
    </>
  );
}

function shownBox(geom: FigureGeom, lookup: BindLookup, measure: Measure, scale: number): Rect {
  const box = figureBounds(geom, lookup, measure);

  if (geom.kind !== "text") return box;
  const gap = TEXT_CLEARANCE / scale;

  return { x: box.x - gap, y: box.y - gap, w: box.w + 2 * gap, h: box.h + 2 * gap };
}

export function FigureSelection(props: FigureSelectionProps) {
  const { figures, resolve, lookup, measure, scale, handles, guides, highlight } = props;
  const line = OUTLINE_WIDTH / scale;
  const [only, ...rest] = figures;
  const bounds = unionBounds(figures.map((geom) => shownBox(geom, lookup, measure, scale)));
  const stroke = { fill: "none", stroke: "var(--selection)", strokeWidth: line };
  const names = handles ? handlesFor(figures) : [];
  const single = only !== undefined && rest.length === 0;
  const resolvedOnly = single ? resolve(only) : undefined;

  return (
    <g data-figure-overlay>
      {figures.map((geom) => {
        const box = geom.kind === "text" ? shownBox(geom, lookup, measure, scale) : undefined;

        return (
          <g key={geom.id} pointerEvents="none">
            {box === undefined ? (
              figureOutline(geom, resolve(geom), stroke)
            ) : (
              <rect x={box.x} y={box.y} width={box.w} height={box.h} {...stroke} />
            )}
          </g>
        );
      })}
      {bounds !== undefined && !single && (
        <rect
          x={bounds.x}
          y={bounds.y}
          width={bounds.w}
          height={bounds.h}
          fill="none"
          stroke="var(--selection)"
          strokeWidth={line}
          strokeDasharray={`${4 / scale} ${3 / scale}`}
          pointerEvents="none"
        />
      )}
      {handles && single && resolvedOnly !== undefined && (
        <Connector geom={only} resolved={resolvedOnly} scale={scale} />
      )}
      {bounds !== undefined &&
        names
          .filter(
            (name) =>
              name.length === 2 ||
              names.length === 2 ||
              (name === "n" || name === "s" ? bounds.w : bounds.h) * scale >= SMALL,
          )
          .map((name) => (
            <Handle
              key={name}
              at={handlePoint(bounds, name)}
              scale={scale}
              name={name}
              id={only?.id ?? ""}
              round={false}
              cursor={CURSORS[name]}
            />
          ))}
      {guides.map((guide) => (
        <line
          key={`${guide.axis}:${guide.at}`}
          {...(guide.axis === "x"
            ? { x1: guide.at, x2: guide.at, y1: guide.from, y2: guide.to }
            : { y1: guide.at, y2: guide.at, x1: guide.from, x2: guide.to })}
          stroke="var(--figure-red)"
          strokeWidth={1 / scale}
          pointerEvents="none"
        />
      ))}
      {highlight !== undefined && <Highlight box={highlight} scale={scale} />}
    </g>
  );
}
