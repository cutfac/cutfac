import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { Feedback, ItemDetail } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { canvasChangeCounts, skippedCounts } from "../../lib/canvas-change.ts";
import { newestPlanning } from "../../lib/creative.ts";
import { changePlanning } from "../../lib/legacy-planning.ts";
import { sendFailed } from "../../lib/notify.ts";
import { usePlanning } from "./planning-context.ts";

/** What the agent changed on the canvas for this request, with a one-step undo. */
export function CanvasChangeLine({
  item,
  feedback,
  onItem,
}: {
  item: ItemDetail;
  feedback: Feedback;
  onItem: (item: ItemDetail) => void;
}) {
  const t = useMessages().canvasChange;
  const planning = usePlanning();
  const [undoing, setUndoing] = useState(false);
  const record = item.planning?.canvasChanges?.findLast((entry) => entry.feedback === feedback.id);

  if (record === undefined) return null;

  const counts = canvasChangeCounts(record);
  const total = counts.added + counts.changed + counts.removed;
  const { stale, repeated } = skippedCounts(record);
  const undone = record.undone !== undefined;

  if (total === 0 && stale === 0 && repeated === 0) return null;

  async function undo() {
    if (undoing || undone) return;
    setUndoing(true);

    try {
      const result = await changePlanning(item, {
        kind: "canvas-undo",
        feedback: feedback.id,
      });

      if (planning !== undefined) planning.writer.update(result);
      else onItem({ ...item, planning: newestPlanning(item.planning, result) });
    } catch (error) {
      sendFailed(error);
    } finally {
      setUndoing(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      {total > 0 ? <span className="tabular-nums">{t.requestChanged(total)}</span> : null}
      {stale > 0 ? <span className="tabular-nums">{t.skippedCount(stale)}</span> : null}
      {repeated > 0 ? <span className="tabular-nums">{t.repeatedNotes(repeated)}</span> : null}
      {total > 0 && undone ? <span>{t.undoneShort}</span> : null}
      {total > 0 && !undone ? (
        <Button variant="ghost" pill size="xs" disabled={undoing} onClick={() => void undo()}>
          {undoing ? <Spinner data-icon="inline-start" /> : null}
          {t.undo}
        </Button>
      ) : null}
    </div>
  );
}
