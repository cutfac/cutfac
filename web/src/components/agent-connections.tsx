import { CopyIcon, PlugZapIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { AgentName } from "../api.ts";
import { desktop, type ConnectionReport } from "../desktop.ts";
import { href } from "../hooks.ts";
import { useMessages } from "../i18n/index.ts";
import { copyText } from "../lib/clipboard.ts";
import { errorText } from "../lib/notify.ts";

/** Tells a mounted notice that connections changed, so it re-reads the real state. */
export const CONNECTIONS_CHANGED = "cutfac:connections-changed";

export function connectionsChanged(): void {
  window.dispatchEvent(new Event(CONNECTIONS_CHANGED));
}

/** The agent a copied prompt may target: detected, explicitly on, and selected when a chooser says so. */
export function selectPromptAgent(
  report: ConnectionReport | undefined,
  preferred?: AgentName | "queue" | undefined,
  enabled?: (result: ConnectionReport["results"][number]) => boolean,
): AgentName | undefined {
  if (report === undefined) return undefined;

  const eligible = report.results.filter(
    (result) =>
      result.detected &&
      !result.off &&
      result.error === undefined &&
      (enabled === undefined || enabled(result)),
  );

  if (preferred !== undefined && preferred !== "queue") {
    const match = eligible.find((result) => result.agent === preferred);

    if (match !== undefined) return match.agent;
  }

  return (eligible.find((result) => result.connected) ?? eligible[0])?.agent;
}

/** Copies a short prompt that connects only the named agent through the absolute connect command. */
export function CopyPromptButton({
  report,
  agent,
}: {
  report: ConnectionReport | undefined;
  agent: AgentName | undefined;
}) {
  const t = useMessages();
  const c = t.onboarding.connections;
  const label = agent === undefined ? undefined : t.setup.agents[agent];

  const copy = () => {
    if (report === undefined || agent === undefined || label === undefined) return;

    copyText(
      c.prompt({ command: report.command, server: report.server, agent, label }),
      c.promptCopied(label),
    );
  };

  return (
    <Button
      variant="outline"
      size="sm"
      disabled={report === undefined || agent === undefined}
      title={label === undefined ? c.promptUnavailable : c.copyPromptFor(label)}
      onClick={copy}
    >
      <CopyIcon data-icon="inline-start" />
      {c.copyPrompt}
    </Button>
  );
}

/**
 * Says once, on the board of a workspace that existed before startup, which agents Cutfac connected
 * for this user, and where to change that. Reloads on focus and successful connection changes, and
 * hides only after the app persisted its dismissal.
 */
export function ConnectionNotice() {
  const tr = useMessages();
  const t = tr.onboarding.connections;
  const [notice, setNotice] = useState<readonly AgentName[]>([]);
  const [error, setError] = useState<string>();
  const [dismissing, setDismissing] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const headless = desktop?.headless;

    if (headless === undefined) return;

    const load = () => {
      const turn = ++seq.current;

      headless.connections().then(
        (report) => {
          if (turn !== seq.current) return;

          const connected = new Set(
            report.results.flatMap((result) =>
              result.connected && !result.off && result.error === undefined ? [result.agent] : [],
            ),
          );

          setNotice(report.notice.filter((agent) => connected.has(agent)));
        },
        () => undefined,
      );
    };

    const onFocus = () => load();
    const onChange = () => load();

    load();
    window.addEventListener("focus", onFocus);
    window.addEventListener(CONNECTIONS_CHANGED, onChange);

    return () => {
      seq.current += 1;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(CONNECTIONS_CHANGED, onChange);
    };
  }, []);

  if (notice.length === 0) return null;

  const names = notice.map((agent) => tr.setup.agents[agent]).join(", ");

  const dismiss = () => {
    const headless = desktop?.headless;

    if (headless === undefined || dismissing) return;

    seq.current += 1;
    setDismissing(true);
    setError(undefined);
    headless.dismissNotice().then(
      () => {
        seq.current += 1;
        setNotice([]);
        setDismissing(false);
      },
      (cause: unknown) => {
        setError(errorText(cause));
        setDismissing(false);
      },
    );
  };

  return (
    <div className="px-6 pt-2">
      <output
        aria-live="polite"
        className="flex flex-col gap-2 rounded-2xl bg-muted px-3 py-2.5 text-sm"
      >
        <div className="flex items-start gap-3">
          <PlugZapIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <SelectionArea className="min-w-0 flex-1 text-pretty text-muted-foreground">
            {t.notice(
              names,
              <a
                href={href("setup")}
                className="font-medium text-foreground underline underline-offset-3 hover:text-foreground/80"
              >
                {t.settingsLink}
              </a>,
            )}
          </SelectionArea>
          <Button
            variant="ghost"
            size="icon-xs"
            className="-my-0.5 -mr-1 shrink-0"
            disabled={dismissing}
            aria-label={t.dismissNotice}
            title={t.dismissNotice}
            onClick={dismiss}
          >
            {dismissing ? <Spinner className="size-3" /> : <XIcon />}
          </Button>
        </div>
        {error === undefined ? null : (
          <SelectionArea role="alert" className="pl-7 text-xs break-words text-destructive">
            {t.dismissFailed(error)}
          </SelectionArea>
        )}
      </output>
    </div>
  );
}
