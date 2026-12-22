import { PanelsTopLeftIcon } from "lucide-react";
import { useMemo } from "react";

import { Button } from "@/components/ui/button";

import { priorPlanning } from "../../../../src/core/planning.ts";
import { canvasOf } from "../../../../src/core/planningCanvas.ts";
import { isPlanning } from "../../../../src/core/planningResult.ts";
import type { ItemDetail } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { clearEditorLanding } from "../../lib/blank-canvas-draft.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { planningEntry } from "../../lib/planning-entry.ts";
import { useCanvasDetach } from "./canvas-window.tsx";
import { BLANK_CANVAS_PICK } from "./creative-page.ts";
import { forgetFocusedRow } from "./story-viewport.ts";

export function PlanningEntryButton({
  item,
  size = "sm",
  variant = "outline",
  blocked = false,
  labelClassName,
  className,
}: {
  item: ItemDetail;
  size?: "xs" | "sm";
  variant?: "ghost" | "outline" | "quiet";
  blocked?: boolean;
  labelClassName?: string;
  className?: string;
}) {
  const t = useMessages().strip;
  const [current, setPick] = useSessionField("storyPick");
  const [history] = useSessionField("history");
  const detach = useCanvasDetach();

  const book = useMemo(
    () => item.planning ?? priorPlanning(item.doc.created ?? "", item.doc.feedback),
    [item.planning, item.doc.created, item.doc.feedback],
  );

  if (item.planningError !== undefined || blocked || history || detach?.detached) return null;

  const entry = planningEntry(book);

  const planned = item.doc.feedback.some(
    (feedback) => feedback.canvas !== undefined || isPlanning(feedback),
  );

  if (
    !entry &&
    (book.versions.length || (item.doc.feedback.length && !canvasOf(book).items.length && !planned))
  )
    return null;

  if (current !== null && current !== undefined) return null;

  return (
    <Button
      size={size}
      variant={variant}
      className={className}
      title={t.planningCanvasTip}
      aria-label={t.planningCanvas}
      onClick={() => {
        forgetFocusedRow(item.id);
        clearEditorLanding(item);
        setPick(entry?.pick ?? BLANK_CANVAS_PICK);
      }}
    >
      <PanelsTopLeftIcon />
      <span className={labelClassName}>{t.planningCanvas}</span>
    </Button>
  );
}
