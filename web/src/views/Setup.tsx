import { CheckIcon, FolderOpenIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { AiAgentsSection } from "@/components/agent-connections-settings";
import { AgentPermissions } from "@/components/agent-permissions";
import { ErrorReportsCard } from "@/components/error-reports";
import { MacAccessCard } from "@/components/mac-access";
import { McpServersCard } from "@/components/mcp-servers";
import { OutdatedAgentNote } from "@/components/outdated-agent";
import { ErrorAlert, Page, Section } from "@/components/page";
import { SelectionArea } from "@/components/selection-area";
import { Badge } from "@/components/ui/badge";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { TrustCard } from "@/components/workspace-trust";

import { api, type AgentStatus, Delivery } from "../api.ts";
import { desktop, type Dictation } from "../desktop.ts";
import { useLive } from "../hooks.ts";
import { useMessages } from "../i18n/index.ts";
import { MOD_KEY } from "../lib/edit-commands.ts";
import { setFollowUp, useFollowUp } from "../lib/follow-up.ts";
import { LiveState } from "../lib/live.ts";
import { errorText, sendFailed } from "../lib/notify.ts";
import { type PermissionView, permissionsApi } from "../permissionsApi.ts";

/** Settings: the agents and what their runs may do, the workspace folder, and the tools for video work. */
export function Setup() {
  const t = useMessages();
  const freshMount = useRef(true);

  const {
    state: agentsLoad,
    data: agents,
    reload,
  } = useLive("agents", () => {
    if (!freshMount.current) return api.agents();

    freshMount.current = false;

    return api.agents({ fresh: true });
  });

  const { data: ws } = useLive("workspace", api.workspace);

  const { state: permissionsLoad, data: permissions } = useLive(
    "agent-permissions",
    permissionsApi.list,
  );

  const headless = desktop?.headless !== undefined;

  return (
    <Page width="narrow" title={t.setup.title} description={t.setup.description}>
      <TrustCard />
      {headless ? (
        <AiAgentsSection
          agents={agents}
          permissions={permissions}
          defaultAgent={ws?.config.agent.default}
          agentsError={LiveState.$is("Failed")(agentsLoad) ? agentsLoad.error : undefined}
          permissionsError={
            LiveState.$is("Failed")(permissionsLoad) ? permissionsLoad.error : undefined
          }
          onReload={reload}
        />
      ) : (
        <Section title={t.setup.connectTitle} description={t.setup.connectBody}>
          {LiveState.$is("Failed")(agentsLoad) ? (
            <div className="py-3">
              <ErrorAlert title={t.setup.agentsError} message={agentsLoad.error} />
            </div>
          ) : agents === undefined ? (
            <div className="flex flex-col gap-2 py-3" aria-busy="true">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : (
            <ItemGroup>
              {agents.map((a) => (
                <AgentRow
                  key={a.agent}
                  status={a}
                  permissions={permissions?.find((p) => p.agent === a.agent)}
                  onChange={reload}
                />
              ))}
              {LiveState.$is("Failed")(permissionsLoad) ? (
                <div className="pb-3">
                  <ErrorAlert title={t.permissions.error} message={permissionsLoad.error} />
                </div>
              ) : null}
            </ItemGroup>
          )}
        </Section>
      )}

      <FollowUpSettings />
      {desktop?.dictation && <DictationSettings dictation={desktop.dictation} />}
      <Section title={t.setup.workspaceTitle} description={t.setup.workspaceBody}>
        {ws === undefined ? (
          <Skeleton className="my-3 h-24 w-full" />
        ) : (
          <ItemGroup>
            <Item variant="row">
              <ItemContent>
                <ItemTitle>{t.setup.name}</ItemTitle>
              </ItemContent>
              <ItemActions>
                <SelectionArea render={<span className="text-sm" />}>{ws.name}</SelectionArea>
              </ItemActions>
            </Item>
            <Item variant="row" className="flex-nowrap">
              <ItemContent className="min-w-0">
                <ItemTitle>{t.setup.folder}</ItemTitle>
                <SelectionArea
                  render={<p className="font-mono text-xs break-all text-muted-foreground" />}
                >
                  {ws.root}
                </SelectionArea>
              </ItemContent>
              {desktop ? (
                <ItemActions>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => desktop?.revealPath(ws.root).catch(sendFailed)}
                  >
                    <FolderOpenIcon data-icon="inline-start" />
                    {t.setup.showFolder}
                  </Button>
                </ItemActions>
              ) : null}
            </Item>
            <Item variant="row">
              <ItemContent>
                <ItemTitle>{t.setup.defaultAgent}</ItemTitle>
              </ItemContent>
              <ItemActions>
                <span className="text-sm">{t.setup.agents[ws.config.agent.default]}</span>
              </ItemActions>
            </Item>
          </ItemGroup>
        )}
      </Section>
      <MacAccessCard />
      <McpServersCard />
      <ErrorReportsCard />
    </Page>
  );
}

function FollowUpSettings() {
  const t = useMessages().setup.followUp;
  const mode = useFollowUp();
  const [saving, setSaving] = useState(false);
  const items = Delivery.literals.map((value) => ({ value, label: t[value] }));

  return (
    <Section title={t.title}>
      <Item variant="row">
        <ItemContent>
          <ItemTitle id="follow-up-label">{t.label}</ItemTitle>
          <ItemDescription id="follow-up-description">
            {t.description[mode](`${MOD_KEY}Enter`)}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Select
            items={items}
            value={mode}
            readOnly={saving}
            onValueChange={(next) => {
              if (next === null || next === mode) return;

              setSaving(true);
              setFollowUp(next)
                .catch(sendFailed)
                .finally(() => setSaving(false));
            }}
          >
            <SelectTrigger
              size="sm"
              aria-labelledby="follow-up-label"
              aria-describedby="follow-up-description"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end" alignItemWithTrigger={false}>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </ItemActions>
      </Item>
    </Section>
  );
}

function DictationSettings({ dictation }: { dictation: Dictation }) {
  const t = useMessages().setup.dictation;
  const [enabled, setEnabled] = useState<boolean>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    dictation.autoCorrect().then(setEnabled, sendFailed);
  }, [dictation]);

  const save = (on: boolean) => {
    setSaving(true);
    dictation
      .setAutoCorrect(on)
      .then(() => setEnabled(on), sendFailed)
      .finally(() => setSaving(false));
  };

  return (
    <Section title={t.title}>
      <Item variant="row">
        <ItemContent>
          <ItemTitle>{t.correct}</ItemTitle>
          <ItemDescription id="dictation-description">{t.description}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <Switch
            aria-label={t.correct}
            aria-describedby="dictation-description"
            checked={enabled === true}
            disabled={saving || enabled === undefined}
            onCheckedChange={save}
          />
        </ItemActions>
      </Item>
    </Section>
  );
}

interface AgentRowProps {
  status: AgentStatus;
  /** How its runs may act, once read. */
  permissions: PermissionView | undefined;
  onChange: () => void;
}

function AgentRow({ status, permissions, onChange }: AgentRowProps) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; detail: string }>();
  const t = useMessages();
  const label = t.setup.agents[status.agent];

  const connect = () => {
    setBusy(true);
    setOutcome(undefined);
    api
      .connectAgent(status.agent)
      .then((result) => {
        setOutcome(result);
        onChange();
      })
      .catch((cause) => setOutcome({ ok: false, detail: errorText(cause) }))
      .finally(() => setBusy(false));
  };

  return (
    <Item variant="row">
      <ItemContent>
        <ItemTitle>{label}</ItemTitle>
        <ItemDescription>
          {status.connected
            ? t.setup.agentReady
            : status.installed
              ? t.setup.agentFound
              : t.setup.agentMissing}
        </ItemDescription>
        <OutdatedAgentNote
          onUpdated={onChange}
          status={status}
          className="text-xs text-muted-foreground"
        />
        {outcome ? (
          <SelectionArea
            render={
              <p
                className={`text-xs ${outcome.ok ? "text-muted-foreground" : "text-destructive"}`}
              />
            }
          >
            {outcome.ok ? outcome.detail : `${t.setup.connectFailed(label)}: ${outcome.detail}`}
          </SelectionArea>
        ) : null}
      </ItemContent>
      <ItemActions>
        {status.connected ? (
          <Badge variant="secondary">
            <CheckIcon />
            {t.setup.connectedBadge}
          </Badge>
        ) : status.installed ? (
          <Button disabled={busy} onClick={connect}>
            {busy ? <Spinner data-icon="inline-start" /> : null}
            {busy ? t.setup.connecting : t.setup.connect}
          </Button>
        ) : (
          <Badge variant="outline">{t.setup.notInstalled}</Badge>
        )}
      </ItemActions>
      {status.installed && permissions !== undefined ? (
        <ItemFooter>
          <div className="w-full">
            <AgentPermissions view={permissions} />
          </div>
        </ItemFooter>
      ) : null}
    </Item>
  );
}
