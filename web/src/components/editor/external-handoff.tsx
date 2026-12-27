import { ClipboardCopyIcon, CopyIcon, XIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { InputGroupButton } from "@/components/ui/input-group";

import { messages, useMessages } from "../../i18n/index.ts";
import { copyText } from "../../lib/clipboard.ts";
import type { SavedExternalHandoff } from "../../lib/external-handoff.ts";
import { SelectionArea } from "../selection-area.tsx";

export function copyHandoffPrompt(prompt: string) {
  const t = messages().composer.handoff;

  try {
    copyText(prompt, t.copied);
  } catch {
    toast.error(t.copyFailed);
  }
}

export function ExternalHandoffButton({
  ready,
  onHandoff,
}: {
  ready: boolean;
  onHandoff: () => void;
}) {
  const t = useMessages().composer.handoff;

  return (
    <span className="inline-flex" title={ready ? undefined : t.hint}>
      <InputGroupButton
        variant="quiet"
        size="xs"
        aria-label={t.button}
        aria-description={t.hint}
        title={t.hint}
        disabled={!ready}
        onClick={onHandoff}
      >
        <ClipboardCopyIcon />
        <span className="@max-[8rem]:hidden">{t.button}</span>
      </InputGroupButton>
    </span>
  );
}

export function ExternalHandoffBanner({
  handoff,
  onDismiss,
}: {
  handoff: SavedExternalHandoff;
  onDismiss: () => void;
}) {
  const t = useMessages().composer.handoff;

  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-2xl bg-muted/60 px-3 py-2">
      <div className="flex items-center gap-1">
        <output className="mr-auto text-xs font-medium break-keep">{t.saved}</output>
        <Button variant="ghost" size="xs" pill onClick={() => copyHandoffPrompt(handoff.prompt)}>
          <CopyIcon />
          {t.copy}
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          pill
          aria-label={t.dismiss}
          title={t.dismiss}
          onClick={onDismiss}
        >
          <XIcon />
        </Button>
      </div>
      <SelectionArea className="max-h-24 overflow-y-auto text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap">
        {handoff.prompt}
      </SelectionArea>
    </div>
  );
}
