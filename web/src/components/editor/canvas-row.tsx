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
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import { rowsOf, type CanvasOp, type CanvasRow } from "../../../../src/core/planningCanvas.ts";
import { useMessages } from "../../i18n/index.ts";
import { READABLE_ZOOM } from "../../lib/canvas-viewport.ts";
import { PLAYING_CUT_LOW_ZOOM } from "../../lib/playing-cut.ts";
import { carryEdits, missingEdits, rowOrigin, rowTitle, workingRow } from "../../lib/row-meta.ts";
import { timeline, type Concept, type Shot } from "../../lib/storyboard.ts";
import {
  DUPLICATE_GAP,
  duplicateFrame,
  duplicatePlace,
  readableFontSize,
  ROW_TITLE_FONT,
  ROW_TITLE_MIN_SCREEN_FONT,
  rowSize,
  temporaryRowPlace,
  visibleRect,
  type MovedFrameItem,
} from "./canvas-board.ts";
import { ReadOnlyCut as Cut } from "./canvas-cut.tsx";
import { roomMoves } from "./canvas-data.ts";
import { CanvasRowControls } from "./canvas-row-controls.tsx";
import { CanvasRowExtras } from "./canvas-row-extras.tsx";
import { CanvasRowHeader, RowPrimary } from "./canvas-row-header.tsx";
import { sizedCanvasItems } from "./mix-row.ts";
import { usePlanning } from "./planning-context.ts";
import { useRowHeaderLayout } from "./use-row-header-layout.ts";

export type RowData = {
  readonly kind: "active" | "inactive" | "temp";
  readonly working: boolean;
  readonly row: CanvasRow | undefined;
  readonly plan: Concept | undefined;
  readonly locked: boolean;
  readonly canDrag: boolean;
  readonly rowActions: boolean;
  readonly selected: boolean;
  readonly selectedCuts?: ReadonlySet<number>;
  readonly toggleCut?: (number: number) => void;
  readonly playingCutId?: string | undefined;
  readonly removeOps: (() => CanvasOp[]) | undefined;
};

export type RowFlowNode = Node<RowData, "row">;

function RowNode({ id, data }: NodeProps<RowFlowNode>) {
  const messages = useMessages();
  const c = messages.canvas;
  const cr = messages.creative;

  const {
    canvas,
    page,
    show,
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
  const { kind, working, row, plan, locked, canDrag, rowActions, selected, playingCutId } = data;
  const plays = (shot: Shot) => playingCutId !== undefined && shot.id === playingCutId;
  const shots = plan?.shots ?? [];
  const beats = timeline(shots);
  const total = beats.at(-1)?.end ?? 0;
  const size = rowSize(shots.length);
  const zoom = useViewportStore((state) => state.transform[2]);
  const toolbar = zoom < 0.8;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const detailed = hovered || focused || selected;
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

        if (moves.length > 0) void sendOps(roomMoves(snapshot.canvas, moves));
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

  const { removeOps } = data;

  const controls = (
    <CanvasRowControls
      place={place}
      duplicate={row === undefined ? undefined : duplicate}
      remove={removeOps && (() => void sendOps(removeOps()))}
      canRemove={canRemove}
      locked={locked}
      forking={forking}
    />
  );

  const {
    layout,
    applying,
    applyVisible,
    missing: missingHeader,
    selectWorking,
    showToolbar,
  } = useRowHeaderLayout({
    kind,
    row,
    plan,
    working,
    viewing,
    versionId,
    changed,
    originBadge,
    missing,
    rowWidth: size.width,
    zoom,
    titleFont,
    forceControlsToolbar: toolbar,
    total,
    versionLabel,
    place: place !== undefined,
  });

  const pinnedExtras =
    layout.extras === "toolbar" &&
    (missingHeader !== undefined || (applyVisible && selectWorking !== undefined));

  const primary = {
    layout,
    changed: changed.length,
    applying,
    actionsDisabled: locked || disabled || making,
    onSelectWorking: selectWorking,
    onApply: versionId !== undefined ? () => adoptRow(versionId) : undefined,
  };

  return (
    <>
      <div
        className="contents"
        onPointerEnter={hoverIn}
        onPointerLeave={hoverOut}
        onFocus={focusIn}
        onBlur={focusOut}
      >
        {/* Clicking the row is a pointer convenience; keyboard users use the open button below. */}
        {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions */}
        <article
          data-free
          aria-label={kind === "inactive" ? `${c.openRow}: ${title}` : c.row}
          onClick={kind === "inactive" ? open : undefined}
          className={cn(
            "relative flex size-full flex-col overflow-hidden rounded-3xl border bg-muted/40 transition-colors outline-none",
            kind === "inactive" &&
              !selected &&
              "hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-selection",
            selected
              ? "border-brand ring-2 ring-brand/40"
              : active && "border-foreground/20 ring-2 ring-foreground/10",
            recent && !selected && "border-foreground/50 ring-2 ring-foreground/30",
          )}
        >
          {kind === "inactive" && open !== undefined && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                open();
              }}
              aria-label={`${c.openRow}: ${title}`}
              className="sr-only focus-visible:not-sr-only focus-visible:m-1 focus-visible:self-start focus-visible:rounded-lg focus-visible:bg-popover focus-visible:px-2 focus-visible:py-1 focus-visible:text-xs focus-visible:shadow-md focus-visible:ring-2 focus-visible:ring-selection focus-visible:outline-none"
            >
              {c.openRow}
            </button>
          )}
          <CanvasRowHeader
            key={versionId}
            kind={kind}
            row={row}
            title={title}
            rename={
              active && !locked && page.kind === "board"
                ? {
                    value: page.plan.title,
                    commit: (value) =>
                      change({ kind: "board", plan: { ...page.plan, title: value } }),
                  }
                : undefined
            }
            detailed={detailed}
            painted={shots.filter((shot) => shot.frame).length}
            titleFont={titleFont}
            titleScaled={titleScaled}
            canDrag={canDrag}
            rowActions={rowActions}
            working={working}
            viewing={viewing}
            versionLabel={versionLabel}
            originBadge={originBadge}
            total={total}
            shotCount={shots.length}
            missing={missingHeader}
            {...primary}
            controls={layout.controls === "header" ? controls : undefined}
            onBringOver={bringOver}
          />
          {kind === "inactive" && (
            <div className="flex min-h-0 flex-1 items-start gap-9 overflow-hidden px-4 pb-4">
              {beats.map(({ shot, number: n, start: s, end: e }) => (
                <div key={shot.id ?? n} className="h-[312px] w-[266px] shrink-0">
                  <Cut
                    shot={shot}
                    number={n}
                    selected={data.selectedCuts?.has(n)}
                    toggleCut={data.toggleCut}
                    openRow={open}
                    start={s}
                    end={e}
                    plan={plan}
                    playing={plays(shot)}
                    lowZoom={zoom < PLAYING_CUT_LOW_ZOOM}
                  />
                </div>
              ))}
            </div>
          )}
        </article>
      </div>
      {showToolbar && (
        <NodeToolbar
          nodeId={id}
          isVisible={detailed || pinnedExtras || layout.floatPrimary === true}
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
          {layout.floatPrimary && <RowPrimary {...primary} />}
          {layout.extras === "toolbar" && (
            <CanvasRowExtras
              workingRow={applyVisible ? selectWorking : undefined}
              missing={missingHeader}
              onBringOver={bringOver}
              actionsDisabled={locked || disabled || making}
            />
          )}
          {detailed && layout.controls === "toolbar" && controls}
        </NodeToolbar>
      )}
    </>
  );
}

export const rowTypes = { row: RowNode };
