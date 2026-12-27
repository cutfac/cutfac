import { CheckIcon, RotateCwIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import {
  CopyPromptButton,
  connectionsChanged,
  selectPromptAgent,
} from "@/components/agent-connections";
import { AgentLogo } from "@/components/agent-logo";
import { ErrorAlert } from "@/components/page";
import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";

import type { AgentName } from "../../api.ts";
import { desktop, type ConnectionChoice, type ConnectionReport } from "../../desktop.ts";
import { useMessages } from "../../i18n/index.ts";
import { errorText } from "../../lib/notify.ts";

type ConnectionResult = ConnectionReport["results"][number];

export interface AgentConnections {
  readonly hasBridge: boolean;
  readonly report: ConnectionReport | undefined;
  readonly rows: readonly ConnectionResult[];
  readonly loading: boolean;
  readonly ready: boolean;
  readonly loadError: string | undefined;
  readonly saveError: string | undefined;
  readonly saving: boolean;
  readonly saved: boolean;
  readonly savedWithErrors: boolean;
  readonly promptAgent: AgentName | undefined;
  readonly enabled: (result: ConnectionResult) => boolean;
  readonly touched: (result: ConnectionResult) => boolean;
  readonly toggle: (agent: AgentName, enabled: boolean) => void;
  readonly save: () => Promise<boolean>;
  readonly refresh: () => void;
}

const sameChoices = (a: readonly ConnectionChoice[], b: readonly ConnectionChoice[]) =>
  a.length === b.length &&
  a.every((choice) => b.find((other) => other.agent === choice.agent)?.enabled === choice.enabled);

const verified = (choice: ConnectionChoice, result: ConnectionResult | undefined) =>
  result !== undefined &&
  result.error === undefined &&
  (choice.enabled ? result.connected && !result.off : !result.connected && result.off);

/** Onboarding's user-scope connection choices, checked when the step opens and again on focus. */
export function useAgentConnections(preferred?: AgentName | undefined): AgentConnections {
  const headless = desktop?.headless;
  const [report, setReport] = useState<ConnectionReport>();
  const [loadError, setLoadError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [checked, setChecked] = useState<Partial<Record<AgentName, boolean>>>({});
  const [submitted, setSubmitted] = useState<readonly ConnectionChoice[]>();
  const [submittedResults, setSubmittedResults] = useState<readonly ConnectionResult[]>();
  const [saving, setSaving] = useState(false);
  const [pendingLoad, setPendingLoad] = useState(false);
  const savingRef = useRef(false);
  const pendingCheck = useRef(false);
  const seq = useRef(0);

  const check = () => {
    if (headless === undefined) return;

    if (savingRef.current) {
      pendingCheck.current = true;

      return;
    }

    const turn = ++seq.current;

    setPendingLoad(true);
    headless.connections().then(
      (next) => {
        if (turn !== seq.current) return;

        setPendingLoad(false);
        setReport(next);
        setLoadError(undefined);
      },
      (cause: unknown) => {
        if (turn !== seq.current) return;

        setPendingLoad(false);
        setLoadError(errorText(cause));
      },
    );
  };

  const effectiveSubmitted = submitted ?? report?.onboarding?.choices;
  const priorResults = submitted !== undefined ? submittedResults : report?.onboarding?.results;

  const unresolvedFailedChoice = (result: ConnectionResult) => {
    const choice = effectiveSubmitted?.find((entry) => entry.agent === result.agent);

    if (choice === undefined || verified(choice, result)) return undefined;

    const prior = priorResults?.find((entry) => entry.agent === result.agent);

    if (prior === undefined || verified(choice, prior)) return undefined;

    return { choice, error: prior.error };
  };

  const rows = (report?.results ?? []).flatMap((result) => {
    if (!result.detected && !effectiveSubmitted?.some((entry) => entry.agent === result.agent))
      return [];

    const unresolved = unresolvedFailedChoice(result);
    const manual = checked[result.agent];

    if (
      unresolved?.error !== undefined &&
      !saving &&
      saveError === undefined &&
      result.error === undefined &&
      (manual === undefined || manual === unresolved.choice.enabled)
    ) {
      return [{ ...result, error: unresolved.error }];
    }

    return [result];
  });

  const enabled = (result: ConnectionResult) =>
    checked[result.agent] ?? unresolvedFailedChoice(result)?.choice.enabled ?? !result.off;

  const touched = (result: ConnectionResult) =>
    checked[result.agent] !== undefined && checked[result.agent] !== !result.off;

  const choices: ConnectionChoice[] = rows.map((result) => ({
    agent: result.agent,
    enabled: enabled(result),
  }));

  const saved = effectiveSubmitted !== undefined && sameChoices(effectiveSubmitted, choices);

  const savedWithErrors =
    saved &&
    effectiveSubmitted.some(
      (choice) =>
        !verified(
          choice,
          report?.results.find((result) => result.agent === choice.agent),
        ),
    );

  const toggle = (agent: AgentName, on: boolean) => {
    if (savingRef.current) return;

    setSaveError(undefined);
    setChecked((current) => ({ ...current, [agent]: on }));
  };

  const save = async (): Promise<boolean> => {
    if (headless === undefined || report === undefined || rows.length === 0) return false;

    if (savingRef.current) return false;

    savingRef.current = true;
    seq.current += 1;
    pendingCheck.current = false;
    setPendingLoad(false);
    setSaving(true);
    setSaveError(undefined);

    try {
      const next = await headless.chooseConnections(choices);

      setReport(next);
      setSubmitted(choices);
      setSubmittedResults(next.results);
      setChecked({});
      setLoadError(undefined);
      connectionsChanged();

      return choices.every((choice) =>
        verified(
          choice,
          next.results.find((entry) => entry.agent === choice.agent),
        ),
      );
    } catch (cause) {
      setSaveError(errorText(cause));

      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);

      if (pendingCheck.current) {
        pendingCheck.current = false;
        check();
      }
    }
  };

  return {
    hasBridge: headless !== undefined,
    report,
    rows,
    loading:
      headless !== undefined && (pendingLoad || (report === undefined && loadError === undefined)),
    ready: headless === undefined || (report !== undefined && loadError === undefined),
    loadError,
    saveError,
    saving,
    saved,
    savedWithErrors,
    promptAgent: selectPromptAgent(report && { ...report, results: rows }, preferred, enabled),
    enabled,
    touched,
    toggle,
    save,
    refresh: check,
  };
}

/** Detected agents to connect for this user, with per-agent results and a copyable prompt. */
export function ConnectionChoices({ connections }: { connections: AgentConnections }) {
  const t = useMessages();
  const c = t.onboarding.connections;
  const id = useId();

  if (!connections.hasBridge) return null;

  const failed =
    connections.loadError === undefined ? null : (
      <div className="flex flex-col gap-3">
        <ErrorAlert title={c.checkFailed} message={connections.loadError} />
        <div>
          <Button variant="outline" size="sm" onClick={connections.refresh}>
            <RotateCwIcon data-icon="inline-start" />
            {c.retry}
          </Button>
        </div>
      </div>
    );

  if (connections.report === undefined) {
    if (failed !== null) return failed;

    return (
      <output className="flex items-center gap-2 text-xs text-muted-foreground" aria-busy="true">
        <Spinner className="size-3" />
        {c.loading}
      </output>
    );
  }

  if (connections.rows.length === 0) return failed;

  const copyBlocked =
    connections.loading ||
    connections.saving ||
    connections.loadError !== undefined ||
    !connections.ready;

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 id={id} className="text-sm font-medium">
          {c.title}
        </h2>
        <p className="text-xs/relaxed text-muted-foreground">{c.body}</p>
      </div>
      {failed}
      <fieldset aria-labelledby={id} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        {connections.rows.map((result) => (
          <ConnectionChoiceRow key={result.agent} result={result} connections={connections} />
        ))}
      </fieldset>
      {connections.saveError === undefined ? null : (
        <ErrorAlert title={c.saveFailed} message={connections.saveError} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <CopyPromptButton
          report={connections.report}
          agent={copyBlocked ? undefined : connections.promptAgent}
        />
        {connections.saved && !connections.savedWithErrors ? (
          <output className="block text-xs text-muted-foreground">{c.choicesSaved}</output>
        ) : null}
      </div>
    </section>
  );
}

function ConnectionChoiceRow({
  result,
  connections,
}: {
  result: ConnectionResult;
  connections: AgentConnections;
}) {
  const t = useMessages();
  const c = t.onboarding.connections;
  const id = useId();
  const label = t.setup.agents[result.agent];
  const touched = connections.touched(result);
  const error = result.error;

  const status =
    error !== undefined || touched
      ? undefined
      : result.connected
        ? c.connected
        : result.off
          ? c.off
          : result.detected
            ? c.notConnected
            : c.notDetected;

  return (
    <Item variant="muted" size="sm">
      <ItemMedia>
        <AgentLogo agent={result.agent} className="size-5" />
      </ItemMedia>
      <ItemContent id={id} className="min-w-0">
        <ItemTitle>{label}</ItemTitle>
        {status === undefined ? null : (
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            {result.connected && result.error === undefined ? (
              <CheckIcon className="size-3.5" />
            ) : null}
            {status}
          </p>
        )}
        {error === undefined ? null : (
          <SelectionArea role="alert" className="text-xs break-words text-destructive">
            {c.resultError(label, error)}
          </SelectionArea>
        )}
      </ItemContent>
      <ItemActions>
        <Switch
          aria-label={c.connectOn(label)}
          aria-describedby={id}
          checked={connections.enabled(result)}
          disabled={connections.saving}
          onCheckedChange={(on) => connections.toggle(result.agent, on)}
        />
      </ItemActions>
    </Item>
  );
}
