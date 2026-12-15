import { useState } from "react";
import { toast } from "sonner";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";

import { api, type AgentStatus } from "../api.ts";
import { publishAgentStatuses } from "../hooks.ts";
import { useMessages } from "../i18n/index.ts";

export function OutdatedAgentNote({
  status,
  className,
  onUpdated,
}: {
  status: AgentStatus;
  className?: string;
  onUpdated?: () => void;
}) {
  const t = useMessages();
  const [state, setState] = useState<"idle" | "updating" | "failed">("idle");
  const { agent, outdated, version } = status;

  if (outdated === undefined || version === undefined) return null;

  const name = t.setup.agents[agent];
  const busy = state === "updating";

  const update = () => {
    setState("updating");
    api.updateAgent(agent).then(
      (list) => {
        const checked = list.find((entry) => entry.agent === agent);

        if (!checked?.version || checked.outdated) {
          setState("failed");

          return;
        }

        publishAgentStatuses(list);
        onUpdated?.();
        setState("idle");
        toast.success(t.setup.agentUpdated(name, checked.version));
      },
      () => setState("failed"),
    );
  };

  return (
    <div className={className}>
      <div className="flex items-center gap-2">
        <SelectionArea className="min-w-0 flex-1">
          {t.setup.agentOutdated(name, version, outdated.minimum)}
        </SelectionArea>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={update}
          title={outdated.update}
        >
          {busy ? t.onboarding.agent.fixing.outdated : t.onboarding.agent.fix.outdated}
        </Button>
      </div>
      {state === "failed" ? (
        <SelectionArea role="alert" className="mt-1">
          {t.setup.updateFailed}
          <code className="block font-mono break-all text-foreground">{outdated.update}</code>
        </SelectionArea>
      ) : null}
    </div>
  );
}
