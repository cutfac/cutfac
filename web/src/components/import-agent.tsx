import { Option } from "effect";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TrustNote } from "@/components/workspace-trust";

import type { AgentChoice, AgentName } from "../api.ts";
import { href, useAgentDiscovery } from "../hooks.ts";
import { useMessages } from "../i18n/index.ts";
import { importAgent, supportsImport } from "../lib/imports.ts";
import { AGENTS } from "../lib/models.ts";

export function useImportAgent(preferred: AgentChoice | undefined) {
  const { statuses, failed, retry } = useAgentDiscovery(true);
  const [chosen, choose] = useState<AgentName>();

  const available = (statuses ?? []).filter(
    (status) => status.installed && status.outdated === undefined && supportsImport(status.agent),
  );

  const loading = !failed && (preferred === undefined || statuses === undefined);

  const agent =
    loading || failed
      ? Option.none<AgentName>()
      : chosen === undefined
        ? importAgent(preferred, available)
        : Option.liftPredicate(chosen, (name) => available.some((status) => status.agent === name));

  const antigravity =
    preferred === "antigravity" ||
    statuses?.some((status) => status.agent === "antigravity" && status.installed);

  return { agent, choose, available, loading, failed, retry, preferred, antigravity };
}

export function ImportAgentField({
  choice: { agent, choose, available, loading, failed, retry, preferred, antigravity },
  disabled,
}: {
  choice: ReturnType<typeof useImportAgent>;
  disabled: boolean;
}) {
  const t = useMessages();
  const id = useId();

  if (loading) return <FieldDescription>{t.imports.checking}</FieldDescription>;

  if (failed)
    return (
      <Field orientation="horizontal">
        <FieldDescription role="alert">{t.imports.checkFailed}</FieldDescription>
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={retry}>
          {t.imports.retry}
        </Button>
      </Field>
    );

  if (available.length === 0)
    return (
      <FieldDescription>
        {(antigravity ? t.imports.noImportAgent : t.imports.noAgent)((text) => (
          <a href={href("setup")}>{text}</a>
        ))}
      </FieldDescription>
    );

  const items = AGENTS.filter(({ agent: name }) => supportsImport(name)).map(
    ({ agent: value, label }) => ({
      value,
      label,
      disabled: !available.some((status) => status.agent === value),
    }),
  );

  return (
    <Field>
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor={id}>{t.imports.agent}</FieldLabel>
        <Select
          items={items}
          value={Option.getOrNull(agent)}
          disabled={disabled}
          onValueChange={(value) => {
            if (value !== null) choose(value);
          }}
        >
          <SelectTrigger id={id}>
            <SelectValue placeholder={t.imports.choose} />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {items.map((option) => (
              <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {preferred === "antigravity" ? (
        <FieldDescription>{t.imports.otherAgent}</FieldDescription>
      ) : null}
      {Option.isSome(agent) ? (
        <TrustNote agent={agent.value} className="text-sm text-muted-foreground" />
      ) : null}
    </Field>
  );
}
