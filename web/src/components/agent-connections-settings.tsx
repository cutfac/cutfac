import { RotateCwIcon } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import {
  connectionsChanged,
  CopyPromptButton,
  selectPromptAgent,
} from "@/components/agent-connections";
import { AgentPermissions } from "@/components/agent-permissions";
import { ClaudeAllowPresetCard } from "@/components/claude-allow-preset";
import { ExternalAccessControls } from "@/components/external-access-settings";
import { OutdatedAgentNote } from "@/components/outdated-agent";
import { ErrorAlert, Section } from "@/components/page";
import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";

import type { AgentChoice, AgentName, AgentStatus } from "../api.ts";
import { desktop, type ConnectionReport } from "../desktop.ts";
import { useMessages } from "../i18n/index.ts";
import { errorText } from "../lib/notify.ts";
import type { PermissionView } from "../permissionsApi.ts";

type ConnectionResult = ConnectionReport["results"][number];

/**
 * Settings > AI agents when the desktop app can register user-scope connections. Each switch shows
 * the real registered state and applies at once, with a failure kept beside its agent. The list
 * refreshes when Settings opens and whenever the window comes back to the front.
 */
export function AiAgentsSection({
  agents,
  permissions,
  defaultAgent,
  agentsError,
  permissionsError,
  onReload,
}: {
  agents: ReadonlyArray<AgentStatus> | undefined;
  permissions: ReadonlyArray<PermissionView> | undefined;
  defaultAgent: AgentChoice | undefined;
  agentsError: string | undefined;
  permissionsError: string | undefined;
  onReload: () => void;
}) {
  const t = useMessages();
  const s = t.setup;
  const headless = desktop?.headless;
  const [report, setReport] = useState<ConnectionReport>();
  const claudeDetected = report?.results.some((r) => r.agent === "claude" && r.detected) ?? false;
  const [accessRefresh, setAccessRefresh] = useState(0);
  const [loadError, setLoadError] = useState<string>();
  const [failures, setFailures] = useState<Partial<Record<AgentName, string>>>({});
  const [busy, setBusy] = useState<{ agent: AgentName; on: boolean }>();
  const seq = useRef(0);
  const busyRef = useRef(false);
  const pendingCheck = useRef(false);

  const check = () => {
    if (headless === undefined) return;

    if (busyRef.current) {
      pendingCheck.current = true;

      return;
    }

    const turn = ++seq.current;

    headless.connections().then(
      (next) => {
        if (turn !== seq.current || busyRef.current) return;

        setReport(next);
        setLoadError(undefined);
        setFailures({});
      },
      (cause: unknown) => {
        if (turn !== seq.current || busyRef.current) return;

        setLoadError(errorText(cause));
      },
    );
  };

  const recheck = useEffectEvent(check);

  useEffect(() => {
    const onFocus = () => recheck();

    recheck();
    window.addEventListener("focus", onFocus);

    return () => window.removeEventListener("focus", onFocus);
  }, []);

  const finish = () => {
    busyRef.current = false;
    setBusy(undefined);

    if (pendingCheck.current) {
      pendingCheck.current = false;
      check();
    }
  };

  const change = (agent: AgentName, enabled: boolean) => {
    if (headless === undefined || busyRef.current) return;

    busyRef.current = true;
    seq.current += 1;
    pendingCheck.current = false;
    setBusy({ agent, on: enabled });
    setFailures((current) => {
      if (current[agent] === undefined) return current;

      const next = { ...current };

      delete next[agent];

      return next;
    });

    headless.setConnection(agent, enabled).then(
      (next) => {
        setReport(next);
        setLoadError(undefined);
        setFailures({});
        connectionsChanged();
        setAccessRefresh((value) => value + 1);
        finish();
      },
      (cause: unknown) => {
        setFailures((current) => ({ ...current, [agent]: errorText(cause) }));
        finish();
      },
    );
  };

  const promptAgent =
    busy !== undefined || loadError !== undefined
      ? undefined
      : selectPromptAgent(report, defaultAgent);

  return (
    <Section
      title={s.connectTitle}
      description={s.connectBodyHeadless}
      action={<CopyPromptButton report={report} agent={promptAgent} />}
    >
      {agentsError === undefined ? null : (
        <div className="py-3">
          <ErrorAlert title={s.agentsError} message={agentsError} />
        </div>
      )}
      {loadError === undefined ? null : <LoadError message={loadError} onRetry={check} />}
      {report === undefined && loadError === undefined && agents === undefined ? (
        <div className="flex flex-col gap-2 py-3" aria-busy="true">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : report === undefined && agents === undefined ? null : (
        <ItemGroup>
          {report !== undefined
            ? report.results.map((result) => (
                <AgentConnectionRow
                  key={result.agent}
                  result={result}
                  status={agents?.find((status) => status.agent === result.agent)}
                  permissions={permissions?.find((view) => view.agent === result.agent)}
                  failure={failures[result.agent]}
                  busy={busy?.agent === result.agent ? busy.on : undefined}
                  locked={busy !== undefined}
                  onToggle={(on) => change(result.agent, on)}
                  onReload={onReload}
                />
              ))
            : (agents ?? []).map((status) => (
                <AgentConnectionRow
                  key={status.agent}
                  result={undefined}
                  status={status}
                  permissions={permissions?.find((view) => view.agent === status.agent)}
                  failure={undefined}
                  busy={undefined}
                  locked={false}
                  onToggle={() => undefined}
                  onReload={onReload}
                />
              ))}
          {permissionsError === undefined ? null : (
            <div className="py-3">
              <ErrorAlert title={t.permissions.error} message={permissionsError} />
            </div>
          )}
        </ItemGroup>
      )}
      {headless?.externalAccess !== undefined && (
        <ExternalAccessControls reloadSignal={accessRefresh} />
      )}
      <ClaudeAllowPresetCard claudeDetected={claudeDetected} />
    </Section>
  );
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const c = useMessages().onboarding.connections;

  return (
    <div className="flex flex-col gap-3 py-3">
      <ErrorAlert title={c.checkFailed} message={message} />
      <div>
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RotateCwIcon data-icon="inline-start" />
          {c.retry}
        </Button>
      </div>
    </div>
  );
}

function AgentConnectionRow({
  result,
  status,
  permissions,
  failure,
  busy,
  locked,
  onToggle,
  onReload,
}: {
  result: ConnectionResult | undefined;
  status: AgentStatus | undefined;
  permissions: PermissionView | undefined;
  failure: string | undefined;
  busy: boolean | undefined;
  locked: boolean;
  onToggle: (enabled: boolean) => void;
  onReload: () => void;
}) {
  const t = useMessages();
  const s = t.setup;
  const id = useId();
  const agent = result?.agent ?? status?.agent;

  if (agent === undefined) return null;

  const label = s.agents[agent];
  const error = result === undefined ? undefined : (failure ?? result.error);

  const description =
    result === undefined
      ? undefined
      : result.connected
        ? s.connectionConnected
        : result.off
          ? s.connectionOff
          : result.detected
            ? s.connectionDetected
            : s.connectionNotDetected;

  return (
    <Item variant="row">
      <ItemContent className="min-w-0">
        <ItemTitle>{label}</ItemTitle>
        {description === undefined ? null : (
          <ItemDescription id={id}>{description}</ItemDescription>
        )}
        {error === undefined ? null : (
          <SelectionArea role="alert" className="text-xs break-words text-destructive">
            {s.connectionError(label, error)}
          </SelectionArea>
        )}
        {status === undefined ? null : (
          <OutdatedAgentNote
            onUpdated={onReload}
            status={status}
            className="text-xs text-muted-foreground"
          />
        )}
      </ItemContent>
      {result === undefined ? null : (
        <ItemActions>
          <Switch
            aria-label={s.connectionToggle(label)}
            aria-describedby={id}
            checked={busy ?? result.connected}
            disabled={!result.detected && !result.connected}
            readOnly={locked}
            onCheckedChange={onToggle}
          />
        </ItemActions>
      )}
      {status?.installed === true && permissions !== undefined ? (
        <ItemFooter>
          <div className="w-full">
            <AgentPermissions view={permissions} />
          </div>
        </ItemFooter>
      ) : null}
    </Item>
  );
}
