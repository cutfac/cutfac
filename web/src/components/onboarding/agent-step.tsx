import { Option } from "effect";
import { ArrowRightIcon, CheckIcon, RotateCwIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { AgentLogo } from "@/components/agent-logo";
import { ErrorAlert } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import type { AgentName } from "../../api.ts";
import type { AgentSetup, CutfacOnboarding } from "../../desktop.ts";
import { useMessages } from "../../i18n/index.ts";
import { errorText } from "../../lib/notify.ts";
import { pickAgent, pickedAgent, workingAgent } from "../../lib/onboarding.ts";
import { ConnectionChoices, useAgentConnections } from "./connection-choices.tsx";
import { FixFailed } from "./fix-failed.tsx";
import { StepActions, StepHeader } from "./frame.tsx";

/** A fix in flight shows the last line it printed; one that failed, the command to run instead. */
type FixRun = { status: "running"; line?: string } | { status: "failed"; command: string };

type Runs = Partial<Record<AgentName, FixRun>>;

const ORDER: ReadonlyArray<AgentName> = ["claude", "codex", "opencode", "antigravity"];

/** How close each state is to ready, so the main button goes to the shortest way there. */
const DISTANCE: Record<AgentSetup["state"], number> = {
  ready: 0,
  signedOut: 1,
  outdated: 2,
  missing: 3,
};

const byOrder = (a: AgentSetup, b: AgentSetup) => ORDER.indexOf(a.agent) - ORDER.indexOf(b.agent);

/** The agent the main button fixes: the one closest to ready, Claude Code on a tie. */
const nearest = (setups: ReadonlyArray<AgentSetup>) =>
  setups.toSorted((a, b) => DISTANCE[a.state] - DISTANCE[b.state] || byOrder(a, b))[0]?.agent;

/**
 * Shows the agents on this Mac and the action to get each ready. Checks again
 * when the window comes back to the front, in case the user fixed one in a terminal. Once one is
 * ready it waits for the user to move on, so they see what was found before the step leaves.
 */
export function AgentStep({
  onboarding,
  restoreDraft = false,
  onDone,
  onBack,
}: {
  onboarding: CutfacOnboarding;
  restoreDraft?: boolean;
  onDone: (agent: AgentName | undefined) => void;
  /** Back to the step before, when there is one. */
  onBack?: (() => void) | undefined;
}) {
  const tr = useMessages();
  const t = tr.onboarding.agent;
  const c = tr.onboarding.connections;
  const [setups, setSetups] = useState<ReadonlyArray<AgentSetup>>();
  const [error, setError] = useState<string>();
  const [runs, setRuns] = useState<Runs>({});
  const [picked, setPicked] = useState(pickedAgent);

  const readyAgents = (setups ?? []).flatMap((setup) =>
    setup.state === "ready" ? [setup.agent] : [],
  );

  const working = workingAgent(readyAgents, picked);
  const unavailable = Option.contains(picked, "antigravity") && Option.isNone(working);
  const choosing = readyAgents.length > 1 || unavailable;
  const connections = useAgentConnections(Option.getOrUndefined(working));
  const hasChoices = connections.hasBridge && connections.rows.length > 0;
  const needsConnectionSave = hasChoices && (!connections.saved || connections.savedWithErrors);
  const fixing = Object.values(runs).some((run) => run.status === "running");

  const disabled = needsConnectionSave
    ? connections.saving || connections.loading || !connections.ready
    : fixing ||
      connections.saving ||
      (connections.hasBridge && (connections.loading || !connections.ready));

  const connectionProblem =
    connections.hasBridge &&
    (connections.loadError !== undefined ||
      connections.saveError !== undefined ||
      connections.savedWithErrors);

  function proceed() {
    if (Option.contains(working, "antigravity")) pickAgent("antigravity");
    onDone(Option.getOrUndefined(working));
  }

  const later = () => onDone(restoreDraft && unavailable ? "antigravity" : undefined);

  const primaryLabel = connections.saving
    ? c.saving
    : hasChoices && (connections.saveError !== undefined || connections.savedWithErrors)
      ? c.retry
      : hasChoices && !connections.saved
        ? c.save
        : t.next;

  const next = () => {
    if (disabled) return;

    if (needsConnectionSave) void connections.save();
    else proceed();
  };

  const pick = (agent: AgentName) => {
    pickAgent(agent);
    setPicked(Option.some(agent));
  };

  const checks = useRef(0);

  /** Finds the agents again. A check that ends after a later one began is dropped. */
  const checkAgents = () => {
    const seq = ++checks.current;

    const initial = restoreDraft && setups === undefined ? onboarding.draft() : undefined;

    return Promise.all([onboarding.agents(), initial]).then(
      ([found, draft]) => {
        if (seq !== checks.current) return;

        if (draft?.agent !== undefined) setPicked(Option.some(draft.agent));

        setSetups(found.toSorted(byOrder));
        setError(undefined);
      },
      (cause) => {
        if (seq === checks.current) setError(errorText(cause));
      },
    );
  };

  const refresh = () => {
    connections.refresh();

    return checkAgents();
  };

  // Back from a terminal or the browser, the user may have signed in or installed one.
  const recheck = useEffectEvent(refresh);

  useEffect(() => {
    const onFocus = () => recheck();

    recheck();
    window.addEventListener("focus", onFocus);

    return () => window.removeEventListener("focus", onFocus);
  }, []);

  useEffect(
    () =>
      onboarding.onFixOutput((agent, line) =>
        setRuns((current) =>
          current[agent]?.status === "running"
            ? { ...current, [agent]: { status: "running", line } }
            : current,
        ),
      ),
    [onboarding],
  );

  const fix = (setup: AgentSetup) => {
    const failed = (command: string) =>
      setRuns((current) => ({ ...current, [setup.agent]: { status: "failed", command } }));

    setRuns((current) => ({ ...current, [setup.agent]: { status: "running" } }));
    onboarding.fixAgent(setup.agent).then(
      (result) => {
        if (!result.ok) {
          failed(result.command);
          void refresh();

          return;
        }

        // Shown running until the check finds it fixed, so its old state doesn't flash between.
        void refresh().then(() =>
          setRuns((current) => {
            const { [setup.agent]: _finished, ...rest } = current;

            return rest;
          }),
        );
      },
      () => {
        failed(setup.fix ?? "");
        void refresh();
      },
    );
  };

  const primary = setups === undefined ? undefined : nearest(setups);

  return (
    <>
      <StepHeader title={t.title} body={t.body} />
      {error !== undefined && setups === undefined ? (
        <div className="flex flex-col gap-3">
          <ErrorAlert title={t.checkFailed} message={error} />
          <div>
            <Button variant="outline" onClick={checkAgents}>
              <RotateCwIcon data-icon="inline-start" />
              {t.tryAgain}
            </Button>
          </div>
        </div>
      ) : setups === undefined ? (
        <ItemGroup aria-busy="true" aria-label={t.checking}>
          {CHECKED.map((agent) => (
            <AgentShell key={agent} agent={agent} lit={false}>
              <ItemContent className="relative min-w-0">
                <ItemTitle>{tr.setup.agents[agent]}</ItemTitle>
                <ItemDescription>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Spinner className="size-3 shrink-0" />
                    <span className="truncate">{t.checkingOne}</span>
                  </span>
                </ItemDescription>
              </ItemContent>
            </AgentShell>
          ))}
        </ItemGroup>
      ) : (
        <ItemGroup>
          {setups.map((setup) => (
            <AgentRow
              key={setup.agent}
              setup={setup}
              run={runs[setup.agent]}
              primary={setup.agent === primary}
              onFix={() => fix(setup)}
              onCheck={checkAgents}
              choice={
                choosing && setup.state === "ready"
                  ? {
                      picked: Option.contains(working, setup.agent),
                      onPick: () => pick(setup.agent),
                    }
                  : undefined
              }
            />
          ))}
        </ItemGroup>
      )}
      <ConnectionChoices connections={connections} />
      {setups === undefined ? null : unavailable ? (
        <p className="text-xs/relaxed text-muted-foreground">{t.unavailable}</p>
      ) : choosing ? (
        <p className="text-xs/relaxed text-muted-foreground">{t.pick}</p>
      ) : Option.isSome(working) ? null : (
        <p className="text-xs/relaxed text-muted-foreground">{t.subscription}</p>
      )}
      {Option.contains(working, "antigravity") ? (
        <p className="text-xs/relaxed text-muted-foreground">{t.antigravity}</p>
      ) : null}
      <StepActions onBack={onBack}>
        {Option.isSome(working) || hasChoices ? (
          <Button size="lg" disabled={disabled} onClick={next}>
            {connections.saving ? <Spinner data-icon="inline-start" /> : null}
            {primaryLabel}
            {connections.saving ? null : <ArrowRightIcon data-icon="inline-end" />}
          </Button>
        ) : null}
        {Option.isNone(working) || connectionProblem ? (
          <Button
            size="lg"
            variant="ghost"
            disabled={connections.saving}
            onClick={() => (Option.isSome(working) ? proceed() : later())}
          >
            {Option.isSome(working) ? c.continueWithout : t.later}
            <ArrowRightIcon data-icon="inline-end" />
          </Button>
        ) : null}
      </StepActions>
    </>
  );
}

/** A ready agent offered to pick, when both are. */
interface Choice {
  picked: boolean;
  onPick: () => void;
}

/** The agents the step looks for, in the order it shows them. */
const CHECKED = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
] as const satisfies ReadonlyArray<AgentName>;

/** The glow behind each agent's mark, in its own colors. */
const GLOW = {
  opencode: "bg-foreground",
  claude: "bg-claude",
  codex: "bg-linear-to-br from-codex-from via-codex-via to-codex-to",
  antigravity: "bg-linear-to-br from-antigravity-from via-antigravity-via to-antigravity-to",
} satisfies Record<AgentName, string>;

/** A faint wash of the same color across the whole row, fading out only at its far end. */
const WASH = {
  opencode: "from-foreground/15 via-foreground/5",
  claude: "from-claude/22 via-claude/10",
  codex: "from-codex-via/22 via-codex-via/10",
  antigravity: "from-antigravity-from/14 via-antigravity-via/10 to-antigravity-to/12",
} satisfies Record<AgentName, string>;

/**
 * One agent, with its own mark on a soft glow of its colors that brightens once it is ready, so
 * the step reads as the two apps the user knows rather than two lines of text.
 */
function AgentRow({
  setup,
  run,
  primary,
  onFix,
  onCheck,
  choice,
}: {
  setup: AgentSetup;
  run: FixRun | undefined;
  primary: boolean;
  onFix: () => void;
  onCheck: () => void;
  /** With both ready, whether this one makes the videos, and how to pick it. */
  choice: Choice | undefined;
}) {
  const t = useMessages();
  const copy = t.onboarding.agent;
  const { state } = setup;

  const description = state === "outdated" ? copy.state.outdated(setup.version) : copy.state[state];

  return (
    <AgentShell
      agent={setup.agent}
      lit={state === "ready" && (choice === undefined || choice.picked)}
      choice={choice}
      label={t.setup.agents[setup.agent]}
    >
      <ItemContent className="relative min-w-0">
        <ItemTitle>{t.setup.agents[setup.agent]}</ItemTitle>
        {run?.status === "running" && state !== "ready" ? (
          <ItemDescription>
            <span className="flex min-w-0 items-center gap-1.5">
              <Spinner className="size-3 shrink-0" />
              <span className="truncate">
                {state !== "signedOut" && run.line !== undefined ? run.line : copy.fixing[state]}
              </span>
            </span>
          </ItemDescription>
        ) : state === "ready" ? (
          <ItemDescription>
            <span className="flex items-center gap-1 text-foreground">
              <CheckIcon className="size-3.5" />
              {description}
            </span>
          </ItemDescription>
        ) : (
          <ItemDescription>{description}</ItemDescription>
        )}
      </ItemContent>
      <ItemActions className="relative">
        {choice?.picked === true ? (
          <span className="text-xs font-medium text-brand">{copy.picked}</span>
        ) : state === "ready" ? null : (
          <Button
            variant={primary ? "default" : "outline"}
            disabled={run?.status === "running"}
            onClick={onFix}
          >
            {copy.fix[state]}
          </Button>
        )}
      </ItemActions>
      {run?.status === "failed" && state !== "ready" ? (
        <FixFailed command={run.command} onCheck={onCheck} />
      ) : null}
    </AgentShell>
  );
}

/** An agent's row as both the check and its result show it: its colors, its mark, and what follows. */
function AgentShell({
  agent,
  lit,
  choice,
  label,
  children,
}: {
  agent: AgentName;
  lit: boolean;
  choice?: Choice | undefined;
  label?: string;
  children: ReactNode;
}) {
  return (
    <Item variant="muted" className="relative overflow-hidden">
      {choice === undefined ? null : (
        <>
          <button
            type="button"
            aria-pressed={choice.picked}
            aria-label={label}
            onClick={choice.onPick}
            className="absolute inset-0 z-10 rounded-2xl outline-none hover:bg-foreground/4 focus-visible:bg-foreground/4"
          />
          {choice.picked ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-brand ring-inset"
            />
          ) : null}
        </>
      )}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 bg-linear-to-r to-transparent transition-opacity duration-700",
          WASH[agent],
          lit ? "opacity-100" : "opacity-40",
        )}
      />
      <ItemMedia className="relative">
        {/* The glow sits right behind the mark, so the light comes from it. */}
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute top-1/2 left-1/2 size-20 -translate-1/2 rounded-full blur-xl transition-opacity duration-700",
            GLOW[agent],
            lit ? "opacity-50" : "opacity-20",
          )}
        />
        <span className="relative flex size-14 items-center justify-center rounded-2xl bg-background/80">
          <AgentLogo agent={agent} className="size-9" />
        </span>
      </ItemMedia>
      {children}
    </Item>
  );
}
