import { GripVerticalIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn, composing } from "@/lib/utils";

import type { CanvasRow } from "../../../../src/core/planningCanvas.ts";
import { useMessages } from "../../i18n/index.ts";
import { ROW_TITLE_FONT } from "./canvas-board.ts";
import { ProductionChips } from "./canvas-productions.tsx";
import { CanvasRowExtras } from "./canvas-row-extras.tsx";
import { MAX_ACTION_SCALE, type HeaderLayout } from "./canvas-row-layout.ts";
import { useTitleEditRequest } from "./canvas-title-edit.ts";

interface Rename {
  readonly value: string;
  readonly commit: (title: string) => void;
}

function EditableTitle({
  title,
  rename,
  rowActions,
}: {
  title: string;
  rename: Rename;
  rowActions: boolean;
}) {
  const { canvas: c, creative: cr } = useMessages();
  const [editing, setEditing] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useTitleEditRequest(() => setEditing(true));

  useLayoutEffect(() => {
    const element = input.current;
    const view = element?.ownerDocument.defaultView;

    if (!editing || !element || !view) return;
    // A palette command closes its modal in the same commit. Let it restore focus first.
    const frame = view.requestAnimationFrame(() => element.select());

    return () => view.cancelAnimationFrame(frame);
  }, [editing]);

  if (!editing)
    return (
      <button
        type="button"
        data-figure-drawable
        title={c.rename}
        className={cn(
          "max-w-full truncate rounded-lg text-left hover:bg-muted/50 focus-visible:bg-muted/50",
          rowActions && "pointer-events-auto",
        )}
        onDoubleClick={() => setEditing(true)}
        onClick={(event) => {
          if (event.detail === 0) setEditing(true);
        }}
      >
        {title || cr.title}
      </button>
    );

  return (
    <input
      ref={input}
      data-direct
      aria-label={cr.title}
      className="pointer-events-auto h-[1.45em] w-full max-w-[26em] min-w-0 rounded-lg bg-input/50 px-1 select-text nopan"
      defaultValue={rename.value}
      onPointerDown={(event) => event.stopPropagation()}
      onBlur={(event) => {
        const { value, defaultValue } = event.currentTarget;
        setEditing(false);

        if (value !== defaultValue) rename.commit(value);
      }}
      onKeyDown={(event) => {
        if (composing(event)) return;

        if (event.key !== "Escape" && event.key !== "Enter") return;
        event.preventDefault();

        if (event.key === "Escape") event.currentTarget.value = event.currentTarget.defaultValue;
        event.currentTarget.blur();
      }}
    />
  );
}

export interface RowPrimaryProps {
  readonly changed: number;
  readonly applying: readonly number[] | undefined;
  readonly actionsDisabled: boolean;
  readonly layout: HeaderLayout;
  readonly onSelectWorking: (() => void) | undefined;
  readonly onApply: (() => void) | undefined;
}

export function RowPrimary({
  changed,
  applying,
  actionsDisabled,
  layout,
  onSelectWorking,
  onApply,
}: RowPrimaryProps) {
  const { canvas: c, creative: cr } = useMessages();
  const applyVisible = applying === undefined && onApply !== undefined && changed > 0;
  const applyLabel = c.applyRowChanges(changed);

  return (
    <>
      {applying !== undefined && (
        <span className="flex shrink-0 items-center gap-1 rounded-lg bg-muted px-1.5 py-0.5 font-medium whitespace-nowrap">
          <Spinner className="size-3" />
          {c.applyingCuts(applying)}
        </span>
      )}
      {applyVisible ? (
        <Button
          size="sm"
          variant="default"
          disabled={actionsDisabled}
          title={layout.compactPrimary ? applyLabel : undefined}
          aria-label={layout.compactPrimary ? applyLabel : undefined}
          onClick={(event) => {
            event.stopPropagation();
            onApply();
          }}
        >
          {layout.compactPrimary ? c.applyRowChangesShort(changed) : applyLabel}
        </Button>
      ) : (
        onSelectWorking !== undefined && (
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
        )
      )}
    </>
  );
}

export interface RowHeaderProps extends RowPrimaryProps {
  readonly kind: "active" | "inactive" | "temp";
  readonly row: CanvasRow | undefined;
  readonly title: string;
  readonly rename: Rename | undefined;
  readonly detailed: boolean;
  readonly painted: number;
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
  readonly controls: ReactNode;
  readonly onBringOver: () => void;
}

export function CanvasRowHeader({
  kind,
  row,
  title,
  rename,
  detailed,
  painted,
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
  controls,
  onBringOver,
  ...primary
}: RowHeaderProps) {
  const { canvas: c, creative: cr, story: s } = useMessages();
  const scale = Math.min(MAX_ACTION_SCALE, titleFont / ROW_TITLE_FONT);
  const { layout, applying, onApply, changed, onSelectWorking, actionsDisabled } = primary;
  const applyVisible = applying === undefined && onApply !== undefined && changed > 0;
  const workingRow = applyVisible && viewing ? onSelectWorking : undefined;

  return (
    <header className="flex h-16 shrink-0 items-center gap-1.5 overflow-hidden px-3 text-xs text-muted-foreground">
      {row !== undefined && (
        <span
          data-canvas-grip
          title={canDrag ? c.drag : undefined}
          className={cn(
            "shrink-0 p-1",
            !detailed && "pointer-events-none opacity-0",
            canDrag
              ? "cursor-grab text-muted-foreground active:cursor-grabbing"
              : "cursor-default text-muted-foreground/35",
          )}
        >
          <GripVerticalIcon className="size-4" />
        </span>
      )}
      <div
        style={titleScaled ? { "--row-title-font": `${titleFont}px` } : undefined}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-1.5 font-medium text-foreground",
          titleScaled ? "text-(length:--row-title-font) leading-tight" : "text-sm",
        )}
      >
        {rename ? (
          <EditableTitle title={title} rename={rename} rowActions={rowActions} />
        ) : (
          <span className="truncate" title={kind === "inactive" ? c.openRow : title}>
            {title}
          </span>
        )}
        {working && (
          <span
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a CSS dot has no image source
            role="img"
            title={cr.current}
            aria-label={cr.current}
            className="size-[0.38em] shrink-0 rounded-full bg-muted-foreground"
          />
        )}
      </div>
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
        {detailed && layout.badges && (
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
          </>
        )}
        {viewing && <span className="shrink-0 whitespace-nowrap">{c.viewing(versionLabel)}</span>}
        {!layout.floatPrimary && <RowPrimary {...primary} />}
        {layout.extras === "header" && (
          <CanvasRowExtras
            workingRow={workingRow}
            missing={missing}
            onBringOver={onBringOver}
            actionsDisabled={actionsDisabled}
          />
        )}
        {detailed && controls}
      </div>
      {detailed && layout.stats && (
        <>
          {kind === "inactive" && (
            <span className="shrink-0 whitespace-nowrap tabular-nums">
              {total}
              {s.seconds} · {shotCount}
              {s.shots}
            </span>
          )}
          {!viewing && versionLabel !== undefined && (
            <span className="shrink-0 whitespace-nowrap tabular-nums">{versionLabel}</span>
          )}
          {painted > 0 && (
            <span className="shrink-0 whitespace-nowrap tabular-nums">
              {s.color} {painted}/{shotCount}
            </span>
          )}
          {row !== undefined && <ProductionChips row={row} rowActions={rowActions} />}
        </>
      )}
    </header>
  );
}
