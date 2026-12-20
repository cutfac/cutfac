import { Button } from "@/components/ui/button";

import { useMessages } from "../../i18n/index.ts";

export interface RowExtrasProps {
  readonly workingRow: (() => void) | undefined;
  readonly missing: { readonly count: number; readonly fromLabel: string } | undefined;
  readonly onBringOver: () => void;
  readonly actionsDisabled: boolean;
}

export function CanvasRowExtras({
  workingRow,
  missing,
  onBringOver,
  actionsDisabled,
}: RowExtrasProps) {
  const { canvas: c, creative: cr } = useMessages();

  return (
    <>
      {workingRow !== undefined && (
        <Button
          size="xs"
          variant="outline"
          disabled={actionsDisabled}
          onClick={(event) => {
            event.stopPropagation();
            workingRow();
          }}
        >
          {cr.currentVersion}
        </Button>
      )}
      {missing !== undefined && (
        <span className="flex shrink-0 items-center gap-1">
          <span className="text-sm font-medium whitespace-nowrap text-foreground select-text">
            {c.missingEdits(missing.count, missing.fromLabel)}
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={actionsDisabled}
            onClick={(event) => {
              event.stopPropagation();
              onBringOver();
            }}
          >
            {c.bringOver}
          </Button>
        </span>
      )}
    </>
  );
}
