import { CopyIcon, RotateCwIcon } from "lucide-react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";

import { useMessages } from "../../i18n/index.ts";
import { copyText } from "../../lib/clipboard.ts";

/** A fix that didn't finish: the command to run in a terminal, to copy, then check again. */
export function FixFailed({ command, onCheck }: { command: string; onCheck: () => void }) {
  const t = useMessages();

  const copyCommand = () => copyText(command, t.onboarding.agent.copied);

  return (
    <div className="flex basis-full flex-col gap-2 pt-1">
      <p className="text-xs text-muted-foreground">{t.onboarding.agent.failed}</p>
      {command === "" ? null : (
        <SelectionArea
          render={<code className="rounded-2xl bg-muted px-2.5 py-2 font-mono text-xs break-all" />}
        >
          {command}
        </SelectionArea>
      )}
      <div className="flex gap-2">
        {command === "" ? null : (
          <Button variant="outline" size="sm" onClick={copyCommand}>
            <CopyIcon data-icon="inline-start" />
            {t.common.copy}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onCheck}>
          <RotateCwIcon data-icon="inline-start" />
          {t.onboarding.agent.checkAgain}
        </Button>
      </div>
    </div>
  );
}
