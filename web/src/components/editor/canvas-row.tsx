import { useReactFlow, type Node, type NodeProps } from "@xyflow/react";
import { CopyIcon, GripVerticalIcon, Trash2Icon } from "lucide-react";
import type { KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { rowsOf, type CanvasRow } from "../../../../src/core/planningCanvas.ts";
import { useMessages } from "../../i18n/index.ts";
import { timeline, type Concept } from "../../lib/storyboard.ts";
import { belowPlace, rowSize, temporaryRowPlace } from "./canvas-board.ts";
import { ReadOnlyCut } from "./canvas-cut.tsx";
import { ProductionChips } from "./canvas-productions.tsx";
import { usePlanning } from "./planning-context.ts";

export type RowData = {
  readonly kind: "active" | "inactive" | "temp";
  readonly row: CanvasRow | undefined;
  readonly plan: Concept | undefined;
  readonly locked: boolean;
  readonly canDrag: boolean;
  readonly selected: boolean;
};

export type RowFlowNode = Node<RowData, "row">;

function RowNode({ data }: NodeProps<RowFlowNode>) {
  const messages = useMessages();
  const s = messages.story;
  const c = messages.canvas;
  const cr = messages.creative;
  const { canvas, page, show, forkRow, sendOps, forking, recentRowId } = usePlanning()!;
  const flow = useReactFlow();
  const { kind, row, plan, locked, canDrag, selected } = data;
  const shots = plan?.shots ?? [];
  const beats = timeline(shots);
  const total = beats.at(-1)?.end ?? 0;
  const versionId = kind === "temp" ? (page.version?.id ?? page.key) : row?.version;

  const versionIndex =
    versionId === undefined ? -1 : page.book.versions.findIndex((v) => v.id === versionId);

  const versionLabel = versionIndex >= 0 ? cr.version(versionIndex + 1) : undefined;
  const canRemove = row !== undefined && rowsOf(canvas).length > 1;
  const active = kind !== "inactive";
  const recent = row !== undefined && row.id === recentRowId;

  const open =
    kind === "inactive" && row !== undefined
      ? () => {
          const version = page.book.versions.find((v) => v.id === row.version);

          if (version !== undefined) show(version);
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

  const title = plan?.title ?? "";

  return (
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
          className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
          title={kind === "inactive" ? c.openRow : title}
        >
          {title}
        </span>
        {kind === "temp" && (
          <span className="shrink-0 rounded-lg bg-muted px-1.5 py-0.5">{c.tempRow}</span>
        )}
        {active && (
          <span className="shrink-0 rounded-lg bg-brand/15 px-1.5 py-0.5 font-medium text-brand">
            {c.active}
          </span>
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
        {place !== undefined && (
          <Button
            size="xs"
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
            size="icon-xs"
            variant="ghost"
            disabled={locked || forking}
            aria-label={c.duplicateRow}
            title={c.duplicateRow}
            onClick={(event) => {
              event.stopPropagation();
              const at = belowPlace(canvas.items, row);

              void forkRow(row, { id: crypto.randomUUID(), x: at.x, y: at.y }).then((placed) => {
                if (placed === undefined) return;
                const size = rowSize(shots.length);
                const viewport = flow.getViewport();

                void flow.setCenter(placed.x + size.width / 2, placed.y + size.height / 2, {
                  zoom: viewport.zoom,
                  duration: 250,
                });
              });
            }}
          >
            <CopyIcon />
          </Button>
        )}
        {row !== undefined && (
          <Button
            size="icon-xs"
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
      </header>
      {kind === "inactive" && (
        <div className="flex min-h-0 flex-1 items-start gap-9 overflow-hidden px-4 pb-4">
          {shots.map((shot, i) => (
            <div key={shot.id ?? i} className="h-[312px] w-[266px] shrink-0">
              <ReadOnlyCut shot={shot} />
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

export const rowTypes = { row: RowNode };
