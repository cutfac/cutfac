import {
  NodeToolbar,
  Position,
  useReactFlow,
  useViewportStore,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { Option } from "effect";
import { CopyIcon, GripVerticalIcon, Trash2Icon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import {
  rowsOf,
  type CanvasRow,
  type PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";
import { useMessages } from "../../i18n/index.ts";
import { carryEdits, missingEdits, rowOrigin, rowTitle } from "../../lib/row-meta.ts";
import { timeline, type Concept } from "../../lib/storyboard.ts";
import {
  DUPLICATE_GAP,
  duplicatePlace,
  itemSize,
  readableFontSize,
  ROW_TITLE_FONT,
  ROW_TITLE_MIN_SCREEN_FONT,
  rowSize,
  temporaryRowPlace,
  type SizedItem,
} from "./canvas-board.ts";
import { ReadOnlyCut } from "./canvas-cut.tsx";
import { rowPlan } from "./canvas-data.ts";
import { ProductionChips } from "./canvas-productions.tsx";
import type { CreativePage } from "./creative-page.ts";
import { usePlanning } from "./planning-context.ts";

export type RowData = {
  readonly kind: "active" | "inactive" | "temp";
  readonly working: boolean;
  readonly row: CanvasRow | undefined;
  readonly plan: Concept | undefined;
  readonly locked: boolean;
  readonly canDrag: boolean;
  readonly selected: boolean;
};

export type RowFlowNode = Node<RowData, "row">;

function sizedCanvasItems(canvas: PlanningCanvas, page: CreativePage): SizedItem[] {
  return canvas.items.map((item) => {
    if (item.kind !== "row") return { id: item.id, x: item.x, y: item.y, ...itemSize(item) };

    const plan =
      item.version === page.key && page.kind === "board"
        ? page.plan
        : rowPlan(page.book, item.version);

    const size = rowSize(plan?.shots.length ?? 0);

    return { id: item.id, x: item.x, y: item.y, ...size };
  });
}

function RowNode({ id, data }: NodeProps<RowFlowNode>) {
  const messages = useMessages();
  const s = messages.story;
  const c = messages.canvas;
  const cr = messages.creative;

  const {
    canvas,
    page,
    show,
    select,
    change,
    forkRow,
    sendOps,
    forking,
    making,
    disabled,
    rowChanges,
    adoptRow,
    recentRowId,
  } = usePlanning()!;

  const flow = useReactFlow();
  const { kind, working, row, plan, locked, canDrag, selected } = data;
  const shots = plan?.shots ?? [];
  const beats = timeline(shots);
  const total = beats.at(-1)?.end ?? 0;
  const size = rowSize(shots.length);
  const toolbar = useViewportStore((state) => state.transform[2] < 0.8);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const focusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef({ canvas, page });

  useLayoutEffect(() => {
    latest.current = { canvas, page };
  }, [canvas, page]);

  useEffect(
    () => () => {
      clearTimeout(hoverTimer.current);
      clearTimeout(focusTimer.current);
    },
    [],
  );

  function hoverIn() {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = undefined;
    setHovered(true);
  }

  function hoverOut() {
    clearTimeout(hoverTimer.current);

    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = undefined;
      setHovered(false);
    }, 150);
  }

  function focusIn() {
    clearTimeout(focusTimer.current);
    focusTimer.current = undefined;
    setFocused(true);
  }

  function focusOut() {
    clearTimeout(focusTimer.current);

    focusTimer.current = setTimeout(() => {
      focusTimer.current = undefined;
      setFocused(false);
    }, 150);
  }

  const titleFont = useViewportStore((state) =>
    readableFontSize(state.transform[2], ROW_TITLE_FONT, ROW_TITLE_MIN_SCREEN_FONT),
  );

  const titleScaled = titleFont > ROW_TITLE_FONT;
  const versionId = kind === "temp" ? (page.version?.id ?? page.key) : row?.version;

  const versionIndex =
    versionId === undefined ? -1 : page.book.versions.findIndex((v) => v.id === versionId);

  const version =
    versionIndex >= 0
      ? page.book.versions[versionIndex]
      : page.version?.id === versionId
        ? page.version
        : undefined;

  const versionLabel = versionIndex >= 0 ? cr.version(versionIndex + 1) : undefined;
  const canRemove = row !== undefined && rowsOf(canvas).length > 1;
  const active = kind !== "inactive";
  const viewing = active && !working;
  const recent = row !== undefined && row.id === recentRowId;
  const workingId = page.book.current;
  const viewedPlan = kind === "active" && page.kind === "board" ? page.plan : plan;

  const rowTarget =
    viewing && versionId !== undefined && viewedPlan !== undefined
      ? { version: versionId, plan: viewedPlan }
      : undefined;

  const missing =
    workingId !== undefined && rowTarget !== undefined
      ? Option.getOrUndefined(missingEdits(page.book, workingId, rowTarget))
      : undefined;

  const fromIndex =
    missing === undefined ? -1 : page.book.versions.findIndex((v) => v.id === missing.from.id);

  const fromLabel = fromIndex < 0 ? undefined : cr.version(fromIndex + 1);

  const changed = row === undefined ? [] : rowChanges(row.version);

  const origin = rowOrigin(version, page.book);

  const parentIndex =
    version?.parent === undefined
      ? -1
      : page.book.versions.findIndex((entry) => entry.id === version.parent);

  const parentLabel = parentIndex >= 0 ? cr.version(parentIndex + 1) : undefined;

  const originBadge =
    origin === undefined
      ? undefined
      : parentLabel === undefined
        ? c.origins[origin]
        : `${c.origins[origin]} · ${c.originFrom(parentLabel)}`;

  const titleVersion =
    version !== undefined && plan !== undefined && version.value.kind === "board"
      ? { ...version, value: { kind: "board" as const, plan } }
      : version;

  const title =
    rowTitle(titleVersion, page.book, { copy: c.rowCopy, option: c.rowOption }) ||
    (plan?.title ?? "");

  function bringOver() {
    if (workingId === undefined || rowTarget === undefined) return;
    const carried = Option.getOrUndefined(carryEdits(page.book, workingId, rowTarget));

    if (carried !== undefined) change({ kind: "board", plan: carried });
  }

  const open =
    kind === "inactive" && row !== undefined
      ? () => {
          const target = page.book.versions.find((v) => v.id === row.version);

          if (target !== undefined) show(target);
        }
      : undefined;

  const tempVersion = kind === "temp" ? page.version : undefined;

  const place =
    tempVersion !== undefined
      ? () => {
          const at = temporaryRowPlace(canvas.items);

          void sendOps([
            {
              op: "add",
              item: {
                id: crypto.randomUUID(),
                kind: "row",
                x: at.x,
                y: at.y,
                version: tempVersion.id,
              },
            },
          ]);
        }
      : undefined;

  function duplicate() {
    if (row === undefined) return;
    const sourceId = row.id;
    const before = new Set(canvas.items.map((item) => item.id));
    const source = { id: sourceId, x: row.x, y: row.y, ...size };
    const { place: target } = duplicatePlace(sizedCanvasItems(canvas, page), source);

    void forkRow(row, { id: crypto.randomUUID(), x: target.x, y: target.y }).then((placed) => {
      if (placed === undefined) return;

      const snapshot = latest.current;
      const items = sizedCanvasItems(snapshot.canvas, snapshot.page);
      const sourceBox = items.find((item) => item.id === sourceId) ?? source;

      // A replayed fork already has its row on the canvas; leave it and the items below it in place.
      if (!before.has(placed.id)) {
        const landed = {
          id: sourceId,
          x: placed.x,
          y: placed.y - size.height - DUPLICATE_GAP,
          width: size.width,
          height: size.height,
        };

        const { moves } = duplicatePlace(
          items.filter((item) => item.id !== placed.id),
          landed,
        );

        if (moves.length > 0)
          void sendOps(
            moves.map((move) => ({ op: "move" as const, id: move.id, x: move.x, y: move.y })),
          );
      }

      const x = Math.min(sourceBox.x, placed.x);
      const y = Math.min(sourceBox.y, placed.y);
      const width = Math.max(sourceBox.x + sourceBox.width, placed.x + size.width) - x;
      const height = Math.max(sourceBox.y + sourceBox.height, placed.y + size.height) - y;

      void flow.fitBounds({ x, y, width, height }, { padding: 0.15, duration: 250 });
    });
  }

  const controls = (
    <>
      {place !== undefined && (
        <Button
          size="sm"
          variant="outline"
          disabled={locked}
          onClick={(event) => {
            event.stopPropagation();
            place();
          }}
        >
          {c.placeOnCanvas}
        </Button>
      )}
      {row !== undefined && (
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={locked || forking}
          aria-label={c.duplicateRow}
          title={c.duplicateRow}
          onClick={(event) => {
            event.stopPropagation();
            duplicate();
          }}
        >
          <CopyIcon />
        </Button>
      )}
      {row !== undefined && (
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={locked || !canRemove}
          aria-label={c.removeRow}
          title={c.removeRow}
          onClick={(event) => {
            event.stopPropagation();
            void sendOps([{ op: "remove", id: row.id }]);
          }}
        >
          <Trash2Icon />
        </Button>
      )}
    </>
  );

  return (
    <>
      <div
        className="contents"
        onPointerEnter={hoverIn}
        onPointerLeave={hoverOut}
        onFocus={focusIn}
        onBlur={focusOut}
      >
        <article
          data-free
          aria-label={kind === "inactive" ? `${c.openRow}: ${title}` : c.row}
          {...(kind === "inactive"
            ? {
                role: "button",
                tabIndex: 0,
                onClick: open,
                onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
                  if (event.target !== event.currentTarget) return;

                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    open?.();
                  }
                },
              }
            : {})}
          className={cn(
            "relative flex size-full flex-col overflow-hidden rounded-3xl border bg-muted/40 transition-colors outline-none",
            kind === "inactive" &&
              !selected &&
              "hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-selection",
            selected
              ? "border-brand ring-2 ring-brand/40"
              : active && "border-brand/50 ring-2 ring-brand/25",
            recent && !selected && "border-selection ring-2 ring-selection/60",
          )}
        >
          <header className="flex h-16 shrink-0 items-center gap-1.5 overflow-hidden px-3 text-xs text-muted-foreground">
            {row !== undefined && (
              <span
                data-canvas-grip
                title={canDrag ? c.drag : undefined}
                className={cn(
                  "shrink-0 p-1",
                  canDrag
                    ? "cursor-grab text-muted-foreground active:cursor-grabbing"
                    : "cursor-default text-muted-foreground/35",
                )}
              >
                <GripVerticalIcon className="size-4" />
              </span>
            )}
            <span
              style={titleScaled ? { "--row-title-font": `${titleFont}px` } : undefined}
              className={cn(
                "min-w-0 flex-1 truncate font-medium text-foreground",
                titleScaled ? "text-(length:--row-title-font) leading-tight" : "text-sm",
              )}
              title={kind === "inactive" ? c.openRow : title}
            >
              {title}
            </span>
            {originBadge !== undefined && (
              <span className="shrink-0 rounded-lg bg-muted px-1.5 py-0.5" title={originBadge}>
                {originBadge}
              </span>
            )}
            {kind === "temp" && (
              <span className="shrink-0 rounded-lg bg-muted px-1.5 py-0.5">{c.tempRow}</span>
            )}
            {working && (
              <span className="shrink-0 rounded-lg bg-brand/15 px-1.5 py-0.5 font-medium text-brand">
                {cr.current}
              </span>
            )}
            {viewing && <span className="shrink-0">{c.viewing}</span>}
            {missing !== undefined && fromLabel !== undefined && (
              <span className="flex shrink-0 items-center gap-1">
                {c.missingEdits(missing.shots.length, fromLabel)}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={locked || disabled || making}
                  onClick={(event) => {
                    event.stopPropagation();
                    bringOver();
                  }}
                >
                  {c.bringOver}
                </Button>
              </span>
            )}
            {viewing && versionId !== undefined && (
              <Button
                size="xs"
                variant="outline"
                disabled={locked || disabled || making}
                onClick={(event) => {
                  event.stopPropagation();
                  void select("select", versionId);
                }}
              >
                {cr.currentVersion}
              </Button>
            )}
            {row !== undefined && changed.length > 0 && (
              <Button
                size="sm"
                variant="default"
                disabled={making || disabled || locked}
                onClick={(event) => {
                  event.stopPropagation();
                  adoptRow(row.version);
                }}
              >
                {c.applyRowChanges(changed.length)}
              </Button>
            )}
            <span className="shrink-0 tabular-nums">
              {total}
              {s.seconds} · {shots.length}
              {s.shots}
            </span>
            {versionLabel !== undefined && (
              <span className="shrink-0 tabular-nums">{versionLabel}</span>
            )}
            {row !== undefined && <ProductionChips row={row} />}
            {!toolbar && controls}
          </header>
          {kind === "inactive" && (
            <div className="flex min-h-0 flex-1 items-start gap-9 overflow-hidden px-4 pb-4">
              {beats.map(({ shot, number, start, end }) => (
                <div key={shot.id ?? number} className="h-[312px] w-[266px] shrink-0">
                  <ReadOnlyCut shot={shot} number={number} start={start} end={end} />
                </div>
              ))}
            </div>
          )}
        </article>
      </div>
      {toolbar && (
        <NodeToolbar
          nodeId={id}
          isVisible={hovered || focused || selected}
          position={Position.Top}
          align="end"
          data-direct
          onPointerDown={(event) => event.stopPropagation()}
          onPointerEnter={hoverIn}
          onPointerLeave={hoverOut}
          onFocus={focusIn}
          onBlur={focusOut}
          className="flex items-center gap-1 rounded-2xl border bg-card p-1 text-card-foreground shadow-md nopan"
        >
          {controls}
        </NodeToolbar>
      )}
    </>
  );
}

export const rowTypes = { row: RowNode };
