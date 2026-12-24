import { Match, Option } from "effect";
import { ChevronRightIcon, CircleStopIcon, WrenchIcon } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";

import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { MessageHeader } from "@/components/ui/message";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import type { RunSession } from "../../../../src/core/agentParse.ts";
import type { AgentName, AgentStatus } from "../../api.ts";
import { useMessages, type Messages } from "../../i18n/index.ts";
import { answerer } from "../../lib/models.ts";
import { replyText } from "../../lib/reply-emphasis.ts";
import {
  closingReply,
  groupSteps,
  type RunStep,
  type RunView,
  type ToolStep,
} from "../../lib/run.ts";
import { ClosingReply, Reply } from "./agent-question.tsx";
import { ApprovalCard, type OnAnswer } from "./approval-card.tsx";
import { QuestionCard } from "./question-card.tsx";
import { useRenderLine } from "./render-card.tsx";
import { ReportProblem } from "./report-problem.tsx";
import { SignInAgain } from "./sign-in-again.tsx";

/** Past this many stretches of text and tool calls, a finished run folds them away behind its reply. */
const FOLD_STEPS = 4;

/** What the running line says: what waits on the user first, then what the agent is busy with. */
function runningText(run: RunView, rendering: string | undefined, t: Messages) {
  if (run.approvals.length > 0) return t.approval.waiting;

  return run.compacting ? t.chat.compacting : (rendering ?? t.chat.working);
}

/**
 * The agent's answer to one message: the steps it took, what it asks before going on, its reply,
 * and how it ended. The message adds what it offers next.
 */
export function RunReport({
  run,
  followUps = [],
  statuses,
  onStop,
  onAnswer,
  onReply,
  renderReply,
}: {
  run: RunView;
  renderReply?: ((text: string) => ReactNode) | undefined;
  followUps?: ReadonlyArray<{ id: string; after: number; content: ReactNode }> | undefined;
  /** What the agents list, to name the model the run used. */
  statuses?: ReadonlyArray<AgentStatus> | undefined;
  onStop: () => void;
  /** Where the run can ask the user; a run with nowhere to ask is turned down instead. */
  onAnswer?: OnAnswer | undefined;
  /** Where the user's answer goes while the run waits on what it asked at its end. */
  onReply?: ((body: string) => Promise<void>) | undefined;
}) {
  const { steps, reply } = closingReply(run.steps, run.reply);
  const t = useMessages();
  const rendering = useRenderLine();
  const agentName = Option.getOrElse(run.agent, (): AgentName => "claude");
  const agent = t.setup.agents[agentName];
  const remaining = steps.slice(followUps.at(-1)?.after ?? 0);

  return (
    <>
      <MessageHeader>{answerer(run.agent, run.settings, statuses, t)}</MessageHeader>
      {followUps.map(({ id, after, content }, index) => {
        const before = steps.slice(followUps[index - 1]?.after ?? 0, after);

        return (
          <Fragment key={id}>
            {before.length > 0 ? <Steps steps={before} running={false} /> : null}
            {content}
          </Fragment>
        );
      })}
      {remaining.length > 0 ? <Steps steps={remaining} running={run.running} /> : null}
      {renderReply ? (
        renderReply(Option.getOrElse(reply, () => ""))
      ) : Option.isSome(reply) ? (
        <ClosingReply text={reply.value} onAnswer={onReply} />
      ) : null}
      {run.running && run.session ? <SessionLine session={run.session} /> : null}
      {onAnswer === undefined
        ? null
        : run.approvals.map((approval) => {
            const Card = approval.kind === "question" ? QuestionCard : ApprovalCard;

            return <Card key={approval.id} approval={approval} agent={agent} onAnswer={onAnswer} />;
          })}
      {run.running ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          {runningText(run, rendering, t)}
          <Button variant="ghost" size="xs" onClick={onStop}>
            <CircleStopIcon data-icon="inline-start" />
            {t.chat.stop}
          </Button>
        </div>
      ) : null}
      {Match.value(run.status).pipe(
        Match.when({ _tag: "Some", value: "failed" }, () =>
          run.signedOut ? (
            <SignInAgain
              agent={agentName}
              error={Option.getOrUndefined(run.error)}
              report={<ReportProblem run={run} agent={agentName} />}
            />
          ) : (
            <>
              <Bubble variant="destructive">
                <BubbleContent>
                  <p className="whitespace-pre-wrap">
                    {Option.getOrElse(run.error, () => t.chat.failed)}
                  </p>
                </BubbleContent>
              </Bubble>
              <ReportProblem run={run} agent={agentName} />
            </>
          ),
        ),
        Match.when({ _tag: "Some", value: "stopped" }, () => (
          <p className="text-sm text-muted-foreground">
            {run.interrupted ? t.chat.interrupted : t.chat.stopped}
          </p>
        )),
        Match.orElse(() => null),
      )}
    </>
  );
}

const MAX_COMMAND_NAMES = 3;

const MAX_COMMAND_CHARS = 55;

const ACP_COMMAND_CAP = 64;

function SessionLine({ session }: { session: RunSession }) {
  const { chat } = useMessages();
  const { plan, usage, mode, commands } = session;
  const parts = [];

  if (plan && plan.total > 0) parts.push(chat.planProgress(plan.completed, plan.total));

  if (usage && usage.size > 0)
    parts.push(chat.contextUsed(Math.round((usage.used / usage.size) * 100)));

  if (mode && !/[/\\]/.test(mode)) parts.push(chat.sessionMode(mode));
  const names = commands?.filter((name) => name && !/[/\\]/.test(name));

  if (names?.length) {
    const joined = names.join(", ");
    const compact = names.length <= MAX_COMMAND_NAMES && joined.length <= MAX_COMMAND_CHARS;

    parts.push(
      compact
        ? chat.sessionCommands(joined)
        : chat.sessionCommandsCount(names.length, names.length >= ACP_COMMAND_CAP),
    );
  }

  return parts.length ? (
    <p className="text-xs wrap-anywhere text-muted-foreground tabular-nums">{parts.join(" · ")}</p>
  ) : null;
}

/**
 * What the agent did on the way: what it said, with each run of tool calls summed up in a line
 * that opens to list them. Once it is done, many of these fold away behind the reply.
 */
function Steps({ steps, running }: { steps: ReadonlyArray<RunStep>; running: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const t = useMessages();
  const segments = groupSteps(steps);

  if (!running && segments.length > FOLD_STEPS && !expanded) {
    // A saved run keeps only that it compacted, so the folded one still shows it too.
    return (
      <>
        <Button variant="ghost" size="xs" className="self-start" onClick={() => setExpanded(true)}>
          <WrenchIcon data-icon="inline-start" />
          {t.chat.showSteps}
        </Button>
        {segments.some((segment) => segment.kind === "compaction") ? <CompactionLine /> : null}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      {segments.map((segment, index) => {
        if (segment.kind === "text")
          return <Reply key={segment.key} text={replyText(segment.text)} />;

        if (segment.kind === "compaction") return <CompactionLine key={segment.key} />;

        const active = running && index === segments.length - 1;

        return <ToolGroup key={segment.key} tools={segment.tools} active={active} />;
      })}
    </div>
  );
}

/**
 * A stretch of work, closed to a plain count of steps and open to the calls behind it. While the
 * agent is still on them, the call it made last shows under the count.
 */
function ToolGroup({ tools, active }: { tools: ReadonlyArray<ToolStep>; active: boolean }) {
  const [open, setOpen] = useState(false);
  const t = useMessages();
  const latest = tools.at(-1);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger render={<Button variant="ghost" size="xs" />}>
        <WrenchIcon data-icon="inline-start" />
        {t.chat.stepSummary(tools.length, active)}
        <ChevronRightIcon data-icon="inline-end" className={open ? "rotate-90" : undefined} />
      </CollapsibleTrigger>
      {active && !open && latest !== undefined ? (
        <div className="mt-1.5 ml-6">
          <ToolLine tool={latest} />
        </div>
      ) : null}
      <CollapsibleContent>
        <div className="mt-1.5 ml-6 flex max-h-64 flex-col gap-1.5 overflow-y-auto">
          {tools.map((tool, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- calls only ever append, so position is identity
            <ToolLine key={index} tool={tool} />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Where the agent compacted the conversation and went on from a summary of it, drawn across the
 * steps as Claude Code marks it in its own transcript.
 */
function CompactionLine() {
  const t = useMessages();

  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <div aria-hidden className="h-px flex-1 bg-border" />
      <Tooltip>
        <TooltipTrigger render={<span />}>{t.chat.compacted}</TooltipTrigger>
        <TooltipContent>{t.chat.compactedHint}</TooltipContent>
      </Tooltip>
      <div aria-hidden className="h-px flex-1 bg-border" />
    </div>
  );
}

function ToolLine({ tool }: { tool: ToolStep }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs text-muted-foreground">
      <WrenchIcon className="size-3 shrink-0" />
      <span className="shrink-0 font-medium text-foreground">{tool.name}</span>
      {tool.detail === undefined ? null : <span className="truncate">{tool.detail}</span>}
    </div>
  );
}
