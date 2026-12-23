import { Option } from "effect";

import { cn } from "@/lib/utils";

import type { CanvasItem } from "../../../../src/core/planningCanvas.ts";
import { useMessages } from "../../i18n/index.ts";
import { showBlankCanvasHint, type CanvasHintKind } from "../../lib/canvas-hint.ts";
import { useFigureTools } from "./figures/figure-tools.ts";

export interface CanvasHintOverlayProps {
  readonly hint: Option.Option<CanvasHintKind>;
  readonly previewing: boolean;
  readonly blank: boolean;
  readonly items: readonly Pick<CanvasItem, "kind">[];
  readonly shotCount: number;
  readonly pan: boolean;
  readonly marking: boolean;
  readonly dropping: boolean;
  readonly comparing: boolean;
}

export function CanvasHintOverlay({
  hint,
  previewing,
  blank,
  items,
  shotCount,
  pan,
  marking,
  dropping,
  comparing,
}: CanvasHintOverlayProps) {
  const { story: t, canvas: c } = useMessages();
  const tools = useFigureTools();

  if (Option.isSome(hint)) {
    const valid = hint.value !== "invalid";

    return (
      <p
        className={cn(
          "absolute z-10 text-center text-xs break-keep",
          previewing
            ? "right-64 bottom-5 left-4 @max-2xl/stage:right-4 @max-2xl/stage:bottom-14"
            : "inset-x-3 bottom-16 mx-auto w-fit max-w-full rounded-2xl bg-popover/90 px-3 py-1.5",
          valid ? "pointer-events-none text-muted-foreground" : "text-destructive select-text",
        )}
      >
        {t[hint.value]}
      </p>
    );
  }

  const drawing =
    tools.tool !== undefined ||
    tools.gesture ||
    tools.drag !== undefined ||
    tools.editing !== undefined;

  if (
    !showBlankCanvasHint({
      blank,
      items,
      shotCount,
      pan,
      drawing,
      marking,
      dropping,
      previewing,
      comparing,
    })
  )
    return null;

  return (
    <div className="pointer-events-none absolute inset-0 z-0 flex items-center justify-center px-6 pb-12">
      <p
        data-blank-canvas-hint
        className="max-w-md text-center text-xs leading-relaxed break-keep text-muted-foreground select-none"
      >
        {c.blankHint}
      </p>
    </div>
  );
}
