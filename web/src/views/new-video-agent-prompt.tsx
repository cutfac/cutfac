import { PlugZapIcon } from "lucide-react";
import { useState } from "react";

import { AgentStep } from "@/components/onboarding/agent-step";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

import { api, type AgentChoice } from "../api.ts";
import type { CutfacOnboarding } from "../desktop.ts";
import { publishAgentStatuses } from "../hooks.ts";
import { useMessages } from "../i18n/index.ts";
import { sendFailed } from "../lib/notify.ts";

export function AgentPrompt({
  onboarding,
  onAgent,
}: {
  onboarding: CutfacOnboarding;
  onAgent: (agent: AgentChoice) => void;
}) {
  const t = useMessages().onboarding.agent;
  const [open, setOpen] = useState(false);

  const change = (next: boolean) => {
    setOpen(next);

    if (!next) void api.agents({ fresh: true }).then(publishAgentStatuses, sendFailed);
  };

  return (
    <Empty className="my-auto select-none">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <PlugZapIcon />
        </EmptyMedia>
        <EmptyTitle>{t.draftTitle}</EmptyTitle>
        <EmptyDescription className="break-keep">{t.draftBody}</EmptyDescription>
      </EmptyHeader>
      <Dialog open={open} onOpenChange={change}>
        <DialogTrigger render={<Button variant="outline" size="sm" />}>{t.setup}</DialogTrigger>
        <DialogContent
          aria-label={t.title}
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        >
          <AgentStep
            onboarding={onboarding}
            onDone={(agent) => {
              if (agent !== undefined) onAgent(agent);
              change(false);
            }}
          />
        </DialogContent>
      </Dialog>
    </Empty>
  );
}
