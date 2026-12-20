import { GripVerticalIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import type { CanvasRow } from "../../../../src/core/planningCanvas.ts";
import { useMessages } from "../../i18n/index.ts";
import { ROW_TITLE_FONT } from "./canvas-board.ts";
import { ProductionChips } from "./canvas-productions.tsx";
import { CanvasRowExtras } from "./canvas-row-extras.tsx";
import { MAX_ACTION_SCALE, type HeaderLayout } from "./canvas-row-layout.ts";

export interface RowHeaderProps {
  readonly kind: "active" | "inactive" | "temp";
  readonly row: CanvasRow | undefined;
  readonly title: string;
  readonly titleFont: number;
  readonly titleScaled: boolean;
  readonly canDrag: boolean;
  readonly rowActions: boolean;
  readonly working: boolean;
  readonly viewing: boolean;
  readonly versionLabel: string | undefined;
  readonly originBadge: string | undefined;
  readonly total: number;
  readonly shotCount: number;
  readonly missing: { readonly count: number; readonly fromLabel: string } | undefined;
  readonly changed: number;
  readonly applying: readonly number[] | undefined;
  readonly actionsDisabled: boolean;
  readonly layout: HeaderLayout;
  readonly controls: ReactNode;
  readonly onBringOver: () => void;
  readonly onSelectWorking: (() => void) | undefined;
  readonly onApply: (() => void) | undefined;
}

export function CanvasRowHeader({
  kind,
  row,
  title,
  titleFont,
  titleScaled,
  canDrag,
  rowActions,
  working,
  viewing,
  versionLabel,
  originBadge,
  total,
  shotCount,
  missing,
  changed,
  applying,
  actionsDisabled,
  layout,
  controls,
  onBringOver,
  onSelectWorking,
  onApply,
}: RowHeaderProps) {
  const { canvas: c, creative: cr, story: s } = useMessages();
  const scale = Math.min(MAX_ACTION_SCALE, titleFont / ROW_TITLE_FONT);
  const applyVisible = applying === undefined && onApply !== undefined && changed > 0;
  const applyLabel = applyVisible ? c.applyRowChanges(changed) : undefined;
  const workingRow = applyVisible && viewing ? onSelectWorking : undefined;
  const showingWorking = !applyVisible && viewing && onSelectWorking !== undefined;

  return (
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
      <div
        className={cn(
          // React Flow's no-drag marker; the row drags only by its grip.
          // oxlint-disable-next-line shadcn/no-unknown-classes -- React Flow marker class
          "nodrag flex shrink-0 zoom-(--row-action-zoom) items-center gap-1.5 nopan",
          rowActions && "pointer-events-auto",
        )}
        style={scale > 1 ? { "--row-action-zoom": `${scale}` } : undefined}
        onPointerDown={(event) => event.stopPropagation()}
      >
        {layout.badges && (
          <>
            {originBadge !== undefined && (
              <span
                className="shrink-0 rounded-lg bg-muted px-1.5 py-0.5 whitespace-nowrap"
                title={originBadge}
              >
                {originBadge}
              </span>
            )}
            {kind === "temp" && (
              <span className="shrink-0 rounded-lg bg-muted px-1.5 py-0.5 whitespace-nowrap">
                {c.tempRow}
              </span>
            )}
            {working && (
              <span className="shrink-0 rounded-lg bg-brand/15 px-1.5 py-0.5 font-medium whitespace-nowrap text-brand">
                {cr.current}
              </span>
            )}
            {viewing && (
              <span className="shrink-0 rounded-lg bg-muted px-1.5 py-0.5 whitespace-nowrap">
                {c.viewing}
              </span>
            )}
          </>
        )}
        {applying !== undefined && (
          <span className="flex shrink-0 items-center gap-1 rounded-lg bg-muted px-1.5 py-0.5 font-medium whitespace-nowrap">
            <Spinner className="size-3" />
            {c.applyingCuts(applying)}
          </span>
        )}
        {applyVisible &&
          (layout.compactPrimary ? (
            <Button
              size="sm"
              variant="default"
              disabled={actionsDisabled}
              title={applyLabel}
              aria-label={applyLabel}
              onClick={(event) => {
                event.stopPropagation();
                onApply();
              }}
            >
              {c.applyRowChangesShort(changed)}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="default"
              disabled={actionsDisabled}
              onClick={(event) => {
                event.stopPropagation();
                onApply();
              }}
            >
              {c.applyRowChanges(changed)}
            </Button>
          ))}
        {showingWorking && onSelectWorking !== undefined && (
          <Button
            size="xs"
            variant="outline"
            disabled={actionsDisabled}
            onClick={(event) => {
              event.stopPropagation();
              onSelectWorking();
            }}
          >
            {cr.currentVersion}
          </Button>
        )}
        {layout.extras === "header" && (
          <CanvasRowExtras
            workingRow={workingRow}
            missing={missing}
            onBringOver={onBringOver}
            actionsDisabled={actionsDisabled}
          />
        )}
        {controls}
      </div>
      {layout.stats && (
        <>
          <span className="shrink-0 whitespace-nowrap tabular-nums">
            {total}
            {s.seconds} · {shotCount}
            {s.shots}
          </span>
          {versionLabel !== undefined && (
            <span className="shrink-0 whitespace-nowrap tabular-nums">{versionLabel}</span>
          )}
          {row !== undefined && <ProductionChips row={row} rowActions={rowActions} />}
        </>
      )}
    </header>
  );
}
