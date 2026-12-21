import { LayersIcon } from "lucide-react";

import { AgentLogo } from "@/components/agent-logo";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";

import { useMessages } from "../../i18n/index.ts";
import { sendDestination } from "../../lib/models.ts";
import { MAX_VARIANTS } from "../../lib/requests.ts";
import type { ComposerBoxProps } from "./composer-box.tsx";

/** How many versions the agent should make of one request. */
export function VersionsPicker({
  value,
  onChange,
}: {
  value: number;
  onChange: (versions: number) => void;
}) {
  const t = useMessages();

  const counts = Array.from({ length: MAX_VARIANTS }, (_, index) => ({
    value: index + 1,
    label: t.composer.versions.count(index + 1),
  }));

  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger
        variant="ghost"
        size="sm"
        aria-label={`${t.composer.versions.label}: ${value}`}
      >
        <LayersIcon />
        <span className="tabular-nums">{t.composer.versions.count(value)}</span>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {counts.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function SendTarget({
  statuses,
  agent,
  picks,
}: Pick<ComposerBoxProps, "statuses" | "agent" | "picks">) {
  const t = useMessages();

  if (agent === "queue") return null;

  const destination = sendDestination(statuses, agent, picks, t);

  return (
    <span
      className="flex min-w-0 shrink items-center gap-1 text-xs font-medium text-muted-foreground"
      title={`${t.composer.agent}: ${destination}`}
    >
      <AgentLogo agent={agent} className="size-3.5 shrink-0" />
      <span className="truncate">{destination}</span>
    </span>
  );
}
