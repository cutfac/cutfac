import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

import type { AdoptionPreview } from "../../../../src/core/adoptionSchema.ts";
import { useMessages } from "../../i18n/index.ts";
import { adoptSummary, adoptWarnings } from "../../lib/adopt.ts";
import { useCanvasWindow } from "./canvas-window.tsx";

export function AdoptDialog({
  preview,
  minutes,
  applying,
  onApply,
  onClose,
}: {
  preview: AdoptionPreview;
  minutes?: number | undefined;
  applying: boolean;
  onApply: () => void;
  onClose: () => void;
}) {
  const t = useMessages().adopt;
  const view = useCanvasWindow();
  const summary = adoptSummary(preview, t);
  const warnings = adoptWarnings(preview, t);
  const blocked = preview.blocked.length > 0 || preview.cuts.length === 0;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !applying) onClose();
      }}
    >
      <DialogContent container={view.document.body} showCloseButton={!applying}>
        <DialogHeader>
          <DialogTitle>{t.title}</DialogTitle>
          {summary !== "" && <DialogDescription>{summary}</DialogDescription>}
          <p className="text-sm text-muted-foreground select-text">{t.remake(minutes)}</p>
        </DialogHeader>
        {warnings.length > 0 && (
          <ul className="grid list-disc gap-1 pl-4 text-sm select-text">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={applying} />}>
            {t.cancel}
          </DialogClose>
          <Button disabled={blocked || applying} onClick={onApply}>
            {applying && <Spinner data-icon="inline-start" />}
            {t.apply}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
