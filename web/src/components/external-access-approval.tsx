import { ShieldAlertIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";

import { desktop, type ApprovalPrompt } from "../desktop.ts";
import { useMessages } from "../i18n/index.ts";
import { errorText } from "../lib/notify.ts";

export const EXTERNAL_ACCESS_CHANGED = "cutfac:external-access-changed";

export function ExternalAccessApproval() {
  const [prompts, setPrompts] = useState<readonly ApprovalPrompt[]>([]);
  useEffect(() => desktop?.headless?.onApprovalRequests?.(setPrompts), []);
  const prompt = prompts[0];

  if (!prompt) return null;

  return (
    <ApprovalCard
      key={prompt.id}
      prompt={prompt}
      remaining={prompts.length - 1}
      onDone={() => setPrompts((current) => current.filter(({ id }) => id !== prompt.id))}
    />
  );
}

function ApprovalCard({
  prompt,
  remaining,
  onDone,
}: {
  prompt: ApprovalPrompt;
  remaining: number;
  onDone: () => void;
}) {
  const t = useMessages().app.externalApproval;
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const name = prompt.version ? `${prompt.label} (${prompt.version})` : prompt.label;

  const respond = (allow: boolean) => {
    const headless = desktop?.headless;

    if (!headless || busy) return;
    setBusy(true);
    setFailure(undefined);
    headless.respondApproval({ id: prompt.id, allow }).then(
      () => {
        if (allow) window.dispatchEvent(new Event(EXTERNAL_ACCESS_CHANGED));
        onDone();
      },
      (cause: unknown) => {
        setFailure(errorText(cause));
        setBusy(false);
      },
    );
  };

  return (
    <dialog
      open
      aria-labelledby={titleId}
      aria-live="polite"
      className="fixed right-4 bottom-4 left-auto z-50 m-0 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-2xl border bg-card p-4 text-card-foreground shadow-lg"
    >
      <div className="flex items-start gap-2">
        <ShieldAlertIcon className="mt-0.5 size-4 shrink-0" />
        <SelectionArea id={titleId} className="min-w-0 flex-1 text-sm font-medium break-words">
          {t.title(name)}
        </SelectionArea>
        {remaining > 0 && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {t.more(remaining)}
          </span>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{t.description}</p>
      {failure && (
        <SelectionArea role="alert" className="text-xs break-words text-destructive">
          {t.failed(failure)}
        </SelectionArea>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => respond(false)}>
          {t.deny}
        </Button>
        <Button variant="default" size="sm" disabled={busy} onClick={() => respond(true)}>
          {t.allow}
        </Button>
      </div>
    </dialog>
  );
}
