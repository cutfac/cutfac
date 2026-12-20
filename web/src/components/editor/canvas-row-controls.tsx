import { CopyIcon, Trash2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";

import { useMessages } from "../../i18n/index.ts";

export interface RowControlsProps {
  readonly place: (() => void) | undefined;
  readonly duplicate: (() => void) | undefined;
  readonly remove: (() => void) | undefined;
  readonly canRemove: boolean;
  readonly locked: boolean;
  readonly forking: boolean;
}

export function CanvasRowControls({
  place,
  duplicate,
  remove,
  canRemove,
  locked,
  forking,
}: RowControlsProps) {
  const c = useMessages().canvas;

  return (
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
      {duplicate !== undefined && (
        <Button
          size="sm"
          variant="ghost"
          disabled={locked || forking}
          onClick={(event) => {
            event.stopPropagation();
            duplicate();
          }}
        >
          <CopyIcon />
          {c.duplicateRow}
        </Button>
      )}
      {remove !== undefined && (
        <Button
          size="sm"
          variant="ghost"
          disabled={locked || !canRemove}
          onClick={(event) => {
            event.stopPropagation();
            remove();
          }}
        >
          <Trash2Icon />
          {c.removeRow}
        </Button>
      )}
    </>
  );
}
