import { Option } from "effect";
import { ArrowRightIcon, FolderIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { ErrorAlert } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { AgentName } from "../../api.ts";
import type { CutfacOnboarding, Folder, Sharing, SharingPurpose } from "../../desktop.ts";
import { useMessages } from "../../i18n/index.ts";
import { EMPTY_BRIEF } from "../../lib/brief.ts";
import { errorText } from "../../lib/notify.ts";
import { pickedAgent, suggestedName } from "../../lib/onboarding.ts";
import { StepActions, StepHeader } from "./frame.tsx";
import { SharingChoice } from "./sharing-choice.tsx";

export function ReadyStep({
  onboarding,
  onBack,
  onNeedsBrief,
}: {
  onboarding: CutfacOnboarding;
  onBack: () => void;
  onNeedsBrief: () => void;
}) {
  const t = useMessages().onboarding.ready;

  const [ready, setReady] = useState<{
    folder: Folder;
    name: string;
    sharing: Sharing;
    agent: AgentName | undefined;
  }>();

  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (loadFailed) return;
    let current = true;

    async function load() {
      const [found, draft] = await Promise.all([onboarding.sharing(), onboarding.draft()]);
      let name = suggestedName(draft?.sources ?? [], t.defaultName);
      let folder = await onboarding.workspaceFolder(name);

      if (current && folder.kind === "invalid" && name !== t.defaultName) {
        name = t.defaultName;
        folder = await onboarding.workspaceFolder(name);
      }

      if (!current) return;

      if (folder.kind === "needsBrief") return onNeedsBrief();

      if (folder.kind === "invalid") return setLoadFailed(true);

      setReady({
        folder,
        name,
        agent: draft?.agent ?? Option.getOrUndefined(pickedAgent()),
        sharing: {
          available: found.available,
          errorReports: draft?.sharing?.errorReports ?? found.errorReports,
          usageStats: draft?.sharing?.usageStats ?? found.usageStats,
        },
      });
    }

    void load().catch(() => {
      if (current) setLoadFailed(true);
    });

    return () => {
      current = false;
    };
  }, [onboarding, onNeedsBrief, t.defaultName, loadFailed]);

  // Kept with the other answers; the board saves it once the workspace is there.
  const share = (purpose: SharingPurpose, answer: boolean) => {
    setReady(
      (current) => current && { ...current, sharing: { ...current.sharing, [purpose]: answer } },
    );
    onboarding
      .draft()
      .then((draft) => {
        const kept = draft ?? { brief: EMPTY_BRIEF, sources: [] };

        return onboarding.saveDraft({ ...kept, sharing: { ...kept.sharing, [purpose]: answer } });
      })
      .catch((cause) => setError(errorText(cause)));
  };

  const create = () => {
    if (ready === undefined) return;
    setBusy(true);
    setError(undefined);
    // On success the window loads the board, so only a failure comes back here.
    onboarding.createWorkspace(ready.name, ready.agent).then(
      (failure) => {
        if (failure === undefined) return;

        if (failure.kind === "needsBrief") return onNeedsBrief();

        setError(failure.kind === "failed" ? failure.message : t.failed);
        setBusy(false);
      },
      (cause) => {
        setError(errorText(cause));
        setBusy(false);
      },
    );
  };

  if (loadFailed) {
    return (
      <>
        <ErrorAlert message={t.failed} />
        <StepActions onBack={onBack}>
          <Button size="lg" onClick={() => setLoadFailed(false)}>
            {t.retry}
          </Button>
        </StepActions>
      </>
    );
  }

  if (ready === undefined) {
    return (
      <output className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner /> {t.creating}
      </output>
    );
  }

  const { folder, sharing } = ready;

  return (
    <>
      <StepHeader title={t.title} body={t.body} />
      <div className="flex items-center gap-3 rounded-2xl bg-muted py-3 pr-4 pl-4">
        <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-xs text-muted-foreground">{t.savedIn}</span>
          <span className="truncate font-mono text-xs" title={folder.path}>
            {folder.label}
          </span>
        </div>
      </div>
      {sharing.available ? (
        <SharingChoice value={sharing} disabled={busy} onChange={share} />
      ) : null}
      {error === undefined ? null : <ErrorAlert message={error} />}
      <StepActions onBack={onBack} backDisabled={busy}>
        <Button size="lg" disabled={busy} onClick={create}>
          {busy ? <Spinner data-icon="inline-start" /> : null}
          {busy ? t.creating : t.start}
          {busy ? null : <ArrowRightIcon data-icon="inline-end" />}
        </Button>
      </StepActions>
    </>
  );
}
