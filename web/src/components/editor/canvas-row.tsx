import {
  getViewportForBounds,
  NodeToolbar,
  Position,
  useReactFlow,
  useReactFlowStoreApi,
  useViewportStore,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { Option } from "effect";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { cn } from "@/lib/utils";

import {
  rowsOf,
  type CanvasRow,
  type PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";
import { useMessages } from "../../i18n/index.ts";
import { runningAdopt } from "../../lib/adopt.ts";
import { READABLE_ZOOM } from "../../lib/canvas-viewport.ts";
import { carryEdits, missingEdits, rowOrigin, rowTitle, workingRow } from "../../lib/row-meta.ts";
import { timeline, type Concept } from "../../lib/storyboard.ts";
import {
  DUPLICATE_GAP,
  duplicateFrame,
  duplicatePlace,
  itemSize,
  readableFontSize,
  ROW_TITLE_FONT,
  ROW_TITLE_MIN_SCREEN_FONT,
  rowSize,
  temporaryRowPlace,
  visibleRect,
  type MovedFrameItem,
  type SizedItem,
} from "./canvas-board.ts";
import { ReadOnlyCut } from "./canvas-cut.tsx";
import { rowPlan } from "./canvas-data.ts";
import { CanvasRowControls } from "./canvas-row-controls.tsx";
import { CanvasRowHeader } from "./canvas-row-header.tsx";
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
  const c = messages.canvas;
  const cr = messages.creative;

  const {
    item: detail,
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
  const { viewportStore } = useReactFlowStoreApi();
  const { kind, working, row, plan, locked, canDrag, selected } = data;
  const shots = plan?.shots ?? [];
  const beats = timeline(shots);
  const total = beats.at(-1)?.end ?? 0;
  const size = rowSize(shots.length);
  const zoom = useViewportStore((state) => state.transform[2]);
  const toolbar = zoom < 0.8;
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

  const running =
    versionId === undefined
      ? undefined
      : Option.getOrUndefined(runningAdopt(detail.doc.feedback, versionId));

  const applying =
    running === undefined
      ? undefined
      : running.shots.flatMap((shotId) => {
          const index = shots.findIndex((shot) => shot.id === shotId);

          return index < 0 ? [] : [index + 1];
        });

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
  const workingId = workingRow(page.book);
  const viewedPlan = kind !== "inactive" && page.kind === "board" ? page.plan : plan;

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

  const changed = versionId === undefined ? [] : rowChanges(versionId);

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

      const copy = {
        id: placed.id,
        x: placed.x,
        y: placed.y,
        width: size.width,
        height: size.height,
      };

      // A replayed fork already has its row on the canvas; leave it and the items below it in place.
      let moved: MovedFrameItem[] = [];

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

        moved = moves.flatMap((move) => {
          const old = items.find((item) => item.id === move.id);

          return old === undefined
            ? []
            : [{ id: move.id, before: old, after: { ...old, x: move.x, y: move.y } }];
        });

        if (moves.length > 0)
          void sendOps(
            moves.map((move) => ({ op: "move" as const, id: move.id, x: move.x, y: move.y })),
          );
      }

      const view = viewportStore.getState();
      const viewport = flow.getViewport();
      const pane = { width: view.width, height: view.height };
      const visible = visibleRect(viewport, pane);

      const frame = duplicateFrame({
        source: sourceBox,
        copy,
        moved,
        visible,
        viewport: pane,
        zoom: viewport.zoom,
        minZoom: READABLE_ZOOM,
      });

      const next = getViewportForBounds(
        frame.bounds,
        pane.width,
        pane.height,
        frame.minZoom,
        frame.maxZoom,
        24,
      );

      void flow.setViewport(next, { duration: 250 });
    });
  }

  const controls = (
    <CanvasRowControls
      place={place}
      duplicate={row === undefined ? undefined : duplicate}
      remove={row === undefined ? undefined : () => void sendOps([{ op: "remove", id: row.id }])}
      canRemove={canRemove}
      locked={locked}
      forking={forking}
    />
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
              : active &&
                  (working
                    ? "border-brand/50 ring-2 ring-brand/25"
                    : "border-foreground/20 ring-2 ring-foreground/10"),
            recent && !selected && "border-selection ring-2 ring-selection/60",
          )}
        >
          <CanvasRowHeader
            kind={kind}
            row={row}
            title={title}
            titleFont={titleFont}
            titleScaled={titleScaled}
            canDrag={canDrag}
            working={working}
            viewing={viewing}
            versionLabel={versionLabel}
            originBadge={originBadge}
            total={total}
            shotCount={shots.length}
            missing={
              missing !== undefined && fromLabel !== undefined
                ? { count: missing.count, fromLabel }
                : undefined
            }
            changed={changed.length}
            applying={applying}
            actionsDisabled={locked || disabled || making}
            controls={toolbar ? undefined : controls}
            onBringOver={bringOver}
            onSelectWorking={
              viewing && versionId !== undefined
                ? () => {
                    if (page.saved !== undefined && page.kind === "board")
                      void select("checkpoint");
                    else void select("select", versionId);
                  }
                : undefined
            }
            onApply={
              versionId !== undefined
                ? () => {
                    adoptRow(versionId);
                  }
                : undefined
            }
          />
          {kind === "inactive" && (
            <div className="flex min-h-0 flex-1 items-start gap-9 overflow-hidden px-4 pb-4">
              {beats.map(({ shot, number, start, end }) => (
                <div key={shot.id ?? number} className="h-[312px] w-[266px] shrink-0">
                  <ReadOnlyCut shot={shot} number={number} start={start} end={end} plan={plan} />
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
