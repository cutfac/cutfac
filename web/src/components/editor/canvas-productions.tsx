import { Option } from "effect";
import { VideoIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

import { rowOf, type CanvasRow } from "../../../../src/core/planningCanvas.ts";
import { useMessages } from "../../i18n/index.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { useCanvasDetach } from "./canvas-window.tsx";
import { usePlanning } from "./planning-context.ts";

export function ProductionChips({ row, rowActions }: { row: CanvasRow; rowActions: boolean }) {
  const t = useMessages().canvas;
  const { canvas, item, page } = usePlanning()!;
  const [, setMedia] = useSessionField("media");
  const [, setPick] = useSessionField("storyPick");
  const detach = useCanvasDetach();

  const chips = item.doc.feedback.flatMap((feedback) => {
    const creative = feedback.creative;

    if (creative?.kind !== "produce") return [];
    const matched = Option.getOrUndefined(rowOf(canvas, page.book.versions, creative));

    if (matched?.id !== row.id) return [];
    const file = item.history.versions.findLast((v) => v.feedbackId === feedback.id)?.media;

    return [{ id: feedback.id, file }];
  });

  if (chips.length === 0) return null;

  return (
    <>
      {chips.map(({ id, file }) => (
        <Button
          key={id}
          size="xs"
          variant="soft"
          className={rowActions ? "pointer-events-auto" : undefined}
          title={file ?? t.video}
          aria-label={file ? `${t.openVideo}: ${file}` : t.openVideo}
          onClick={(event) => {
            event.stopPropagation();

            if (file !== undefined) setMedia(file);

            // The board runs in the main window's realm, so this focuses the editor.
            if (detach?.detached) window.focus();
            else setPick(null);
          }}
        >
          <VideoIcon />
          <span className="max-w-28 truncate">{file ?? t.video}</span>
        </Button>
      ))}
    </>
  );
}
