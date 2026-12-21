import { PanelsTopLeftIcon } from "lucide-react";
import { useMemo } from "react";

import { Button } from "@/components/ui/button";

import { priorPlanning } from "../../../../src/core/planning.ts";
import type { ItemDetail } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { planningEntry } from "../../lib/planning-entry.ts";
import { useCanvasDetach } from "./canvas-window.tsx";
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

  const entry = useMemo(
    () => planningEntry(item.planning ?? priorPlanning(item.doc.created ?? "", item.doc.feedback)),
    [item.planning, item.doc.created, item.doc.feedback],
  );

  if (item.planningError !== undefined || blocked || history || detach?.detached) return null;

  if (entry === undefined) return null;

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
        setPick(entry.pick);
      }}
    >
      <PanelsTopLeftIcon />
      <span className={labelClassName}>{t.planningCanvas}</span>
    </Button>
  );
}
