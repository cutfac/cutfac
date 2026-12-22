import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

import type { AdoptionPreview } from "../../../../src/core/adoptionSchema.ts";
import type { Concept } from "../../../../src/core/storyboard.ts";
import { useMessages } from "../../i18n/index.ts";
import { adoptSummary, adoptWarnings } from "../../lib/adopt.ts";
import { shotHeadline } from "../../lib/shot-text.ts";
import { useCanvasWindow } from "./canvas-window.tsx";

export interface AdoptChoice {
  readonly shot: string;
  readonly number: number;
  readonly headline: string;
}

/** The cuts the dialog offers to apply, numbered as in `plan`, in plan order. */
export function adoptChoices(plan: Concept, shots: readonly string[]): readonly AdoptChoice[] {
  const offered = new Set(shots);

  return plan.shots.flatMap((shot, index) =>
    shot.id !== undefined && offered.has(shot.id)
      ? [{ shot: shot.id, number: index + 1, headline: shotHeadline(shot) }]
      : [],
  );
}

export interface AdoptDialogBodyProps {
  readonly choices: readonly AdoptChoice[];
  readonly selected: readonly string[];
  readonly preview?: AdoptionPreview | undefined;
  readonly loading: boolean;
  readonly minutes?: number | undefined;
  readonly applying: boolean;
  readonly disabled?: boolean;
  readonly onToggle: (shot: string, checked: boolean) => void;
  readonly onApply: () => void;
  readonly onClose: () => void;
}

export function AdoptDialogBody({
  choices,
  selected,
  preview,
  loading,
  minutes,
  applying,
  disabled,
  onToggle,
  onApply,
  onClose,
}: AdoptDialogBodyProps) {
  const t = useMessages().adopt;
  const picked = new Set(selected);
  const empty = selected.length === 0;

  const warnings = preview === undefined || empty ? [] : adoptWarnings(preview, t);

  const blocked =
    empty || preview === undefined || preview.blocked.length > 0 || preview.cuts.length === 0;

  return (
    <div className="grid gap-4">
      {!empty && <p className="text-sm text-muted-foreground select-text">{t.remake(minutes)}</p>}
      {loading && (
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the checking line is the live status
        <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Spinner aria-hidden="true" className="size-3" />
          {t.checking}
        </p>
      )}
      <fieldset className="grid gap-0.5" disabled={applying}>
        <legend className="sr-only">{t.choose}</legend>
        {choices.map((choice) => (
          <label
            key={choice.shot}
            className="flex items-baseline gap-2 rounded-xl px-2 py-1.5 text-sm hover:bg-muted/60 has-[:disabled]:opacity-50"
          >
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-brand"
              checked={picked.has(choice.shot)}
              disabled={applying}
              onChange={(event) => onToggle(choice.shot, event.target.checked)}
            />
            <span className="shrink-0 font-medium tabular-nums">{t.cut(choice.number)}</span>
            <span className="min-w-0 text-muted-foreground select-text">{choice.headline}</span>
          </label>
        ))}
      </fieldset>
      {warnings.length > 0 && (
        <ul className="grid list-disc gap-1 pl-4 text-sm select-text">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {empty && <p className="text-xs text-muted-foreground">{t.pick}</p>}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" disabled={applying} onClick={onClose}>
          {t.cancel}
        </Button>
        <Button disabled={disabled || blocked || loading || applying} onClick={onApply}>
          {applying && <Spinner data-icon="inline-start" />}
          {t.apply}
        </Button>
      </div>
    </div>
  );
}

export function AdoptDialog({
  choices,
  selected,
  preview,
  loading,
  minutes,
  applying,
  disabled = false,
  onToggle,
  onApply,
  onClose,
}: AdoptDialogBodyProps) {
  const t = useMessages().adopt;
  const view = useCanvasWindow();
  const summary = preview === undefined || selected.length === 0 ? "" : adoptSummary(preview, t);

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
        </DialogHeader>
        <AdoptDialogBody
          choices={choices}
          selected={selected}
          preview={preview}
          loading={loading}
          minutes={minutes}
          applying={applying}
          disabled={disabled}
          onToggle={onToggle}
          onApply={onApply}
          onClose={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}
