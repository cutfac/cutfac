import { Option } from "effect";
import { ClipboardCopyIcon, CrosshairIcon, HourglassIcon, PencilIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { SentMessage, type ReuseMessage } from "@/components/sent-message";
import { Button } from "@/components/ui/button";
import { ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { Message, MessageContent, MessageFooter, MessageHeader } from "@/components/ui/message";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { sendOnEnter } from "@/lib/utils";

import type { Composition } from "../../../../src/core/composition.ts";
import {
  api,
  type AgentName,
  type AgentStatus,
  type Feedback,
  type FollowUp,
  type ItemDetail,
  type MediaVersion,
  type Variant,
} from "../../api.ts";
import { agentInstalled, href } from "../../hooks.ts";
import { useLocale, useMessages } from "../../i18n/index.ts";
import { canvasChangeCounts, canvasChangeSkipped } from "../../lib/canvas-change.ts";
import { isPlanning, newestPlanning } from "../../lib/creative.ts";
import { AGENTS, agentTitle, answerer } from "../../lib/models.ts";
import { sendFailed } from "../../lib/notify.ts";
import {
  asksUser,
  hasResult,
  materialState,
  runOffer,
  type MaterialState,
} from "../../lib/requests.ts";
import { closingReply, runView, type LiveRun } from "../../lib/run.ts";
import { describeRequestTarget, isEmptyTarget, targetOf, type Target } from "../../lib/target.ts";
import { clockTime } from "../../lib/time.ts";
import type { OnAnswer } from "./approval-card.tsx";
import { SentAttachments } from "./attachments.tsx";
import { usePlanning } from "./planning-context.ts";
import { ProductionPlan } from "./production-plan.tsx";
import { namedFile, Outcome, Result } from "./request-outcome.tsx";
import { RunReport } from "./run-report.tsx";
import { Storyboard } from "./storyboard.tsx";

/** What the chat can do with a request; one object so each message takes one prop for it. */
export interface RequestActions {
  film: Composition | undefined;
  reuse: ReuseMessage;
  show: (feedback: FollowUp) => void;
  retarget: (feedback: Feedback) => void;
  point: (target: Target, name?: string) => void;
  compare: () => void;
  run: (feedback: Feedback, agent: AgentName) => void;
  copy: (feedback: Feedback) => void;
  stop: () => void;
  /** Answer what the agent asks before using a tool; resolves once the answer was sent. */
  answer: OnAnswer;
  /** Send the user's answer to the question the agent ended its run with, as the next request. */
  reply: (feedback: Feedback, body: string) => Promise<void>;
  approve: (feedback: Feedback) => void;
  /** Roll the media back to before the request; resolves once it is back. */
  restore: (feedback: Feedback) => Promise<void>;
  /** Put one of the versions the agent saved in the media; resolves once it is there. */
  pick: (feedback: Feedback, variant: Variant) => Promise<void>;
  /** Put back the version a kept request left the media in; resolves once it is there. */
  backTo: (feedback: Feedback, version: MediaVersion) => Promise<void>;
  /** Change a waiting request; resolves once the change is saved. */
  reword: (feedback: Feedback, body: string) => Promise<void>;
  cancel: (feedback: Feedback) => void;
  /** Replace the item the chat is showing, merging a newer planning book. */
  onItem: (item: ItemDetail) => void;
}

interface RequestProps {
  item: ItemDetail;
  feedback: Feedback;
  /** Its place in the chat, which its pin on the frame shows too. */
  number: number;
  /** For a request lined up behind others, how many run before it. */
  ahead: number | undefined;
  /** The streamed run, when the latest run on this item is about this request. */
  live: Option.Option<LiveRun>;
  statuses: ReadonlyArray<AgentStatus> | undefined;
  actions: RequestActions;
}

export function Request({ item, feedback, number, ahead, live, statuses, actions }: RequestProps) {
  const [rewording, setRewording] = useState(false);
  const state = runView(feedback.run, live, item.running);
  const result = hasResult(item, feedback, state.running);
  const open = feedback.status === "open" && feedback.decision === undefined;
  const offer = runOffer(open, state, result);
  const material = materialState(feedback, open);

  const versions =
    item.planning?.versions.filter((v) => v.feedbackId === feedback.id && !v.manual) ?? [];

  const planned = versions.length > 0;
  const replied = planned || Option.isSome(closingReply(state.steps, state.reply).reply);
  const asks = asksUser(item, feedback, state);

  const planReply =
    planned ||
    (!asks &&
      feedback.canvas === undefined &&
      isPlanning(feedback) &&
      Option.contains(state.status, "done"));

  const t = useMessages();
  const positions = Option.getOrUndefined(live)?.followUpAt;
  const edit = () => setRewording(true);
  const cancel = () => actions.cancel(feedback);

  return (
    // As far apart as Aside sets a request and its reply.
    <div className="flex flex-col gap-8">
      <UserMessage
        item={item}
        feedback={feedback}
        number={number}
        actions={actions}
        waiting={ahead === undefined ? undefined : { edit, cancel }}
        material={material}
      >
        {rewording && ahead !== undefined ? (
          <Reword
            body={feedback.body}
            onSave={(body) =>
              actions.reword(feedback, body).then(() => setRewording(false), sendFailed)
            }
            onCancel={() => setRewording(false)}
          />
        ) : null}
      </UserMessage>
      <Message>
        <MessageContent>
          {ahead === undefined ? (
            <>
              <RunReport
                run={state}
                renderReply={
                  planReply
                    ? (text) => (
                        <Storyboard
                          latest={feedback.id === item.doc.feedback.at(-1)?.id}
                          feedback={feedback}
                          versions={versions}
                          text={text}
                          retry={() => actions.reuse.current?.(feedback.body)}
                        />
                      )
                    : undefined
                }
                followUps={feedback.followUps?.map((message) => ({
                  id: message.id,
                  after: positions?.get(message.id) ?? 0,
                  content: (
                    <>
                      {message.question ? (
                        <p className="whitespace-pre-wrap">{message.question}</p>
                      ) : null}
                      <UserMessage
                        item={item}
                        feedback={message}
                        actions={actions}
                        duringRun={message.question === undefined}
                      />
                    </>
                  ),
                }))}
                statuses={statuses}
                onStop={actions.stop}
                onAnswer={actions.answer}
                onReply={asks ? (body) => actions.reply(feedback, body) : undefined}
              />
              {feedback.canvas === undefined ? null : (
                <CanvasChangeLine item={item} feedback={feedback} onItem={actions.onItem} />
              )}
              {Option.contains(offer, "send") ? (
                <p className="text-sm text-muted-foreground">{t.chat.notSent}</p>
              ) : null}
              {Option.isNone(offer) ? null : (
                <RunActions
                  feedback={feedback}
                  statuses={statuses}
                  retry={offer.value === "retry"}
                  actions={actions}
                />
              )}
            </>
          ) : (
            <Waiting
              feedback={feedback}
              statuses={statuses}
              ahead={ahead}
              onReword={edit}
              onCancel={cancel}
            />
          )}
          {feedback.creative?.kind === "produce" && (
            <ProductionPlan
              item={item}
              feedback={feedback}
              creative={feedback.creative}
              actions={actions}
            />
          )}
          {result ? <Result item={item} feedback={feedback} actions={actions} /> : null}
          <Outcome item={item} feedback={feedback} replied={replied} actions={actions} />
        </MessageContent>
      </Message>
    </div>
  );
}

function UserMessage({
  item,
  feedback,
  number,
  actions,
  waiting,
  material,
  duringRun,
  children,
}: {
  item: ItemDetail;
  feedback: FollowUp & Pick<Feedback, "canvas" | "creative" | "shot" | "storyboard">;
  number?: number;
  actions: RequestActions;
  waiting?: { edit: () => void; cancel: () => void } | undefined;
  material?: MaterialState | undefined;
  duringRun?: boolean | undefined;
  children?: ReactNode;
}) {
  const target = targetOf(feedback, actions.film);
  const show = () => actions.show(feedback);
  const t = useMessages();
  const locale = useLocale();

  const about =
    feedback.media !== undefined
      ? namedFile(item, feedback.media)
      : feedback.creative && feedback.creative.kind !== "auto"
        ? Option.some(t.creative[feedback.creative.kind])
        : isPlanning(feedback)
          ? Option.some(t.story.board)
          : feedback.canvas !== undefined
            ? Option.some(t.canvasChange.request)
            : number === undefined
              ? Option.none<string>()
              : Option.some(t.chat.newMedia);

  return (
    <Message align="end">
      <MessageContent>
        {duringRun ? (
          <p className="self-end text-xs text-muted-foreground">{t.chat.sentDuringRun}</p>
        ) : null}
        {isEmptyTarget(target) ? null : (
          <Button variant="soft" pill size="xs" title={t.chat.showTarget} onClick={show}>
            <CrosshairIcon data-icon="inline-start" />
            <span className="tabular-nums">
              {describeRequestTarget(target, feedback.shot, t.target.boxAt, (cut) =>
                t.strip.cutLabel(cut.number),
              )}
            </span>
          </Button>
        )}
        {children ?? (
          <SentMessage
            body={feedback.body}
            reuse={waiting ? undefined : actions.reuse}
            actions={
              <>
                {isEmptyTarget(target) ? null : (
                  <ContextMenuItem onClick={show}>
                    <CrosshairIcon />
                    {t.chat.showTarget}
                  </ContextMenuItem>
                )}
                {waiting ? (
                  <>
                    <ContextMenuItem onClick={waiting.edit}>
                      <PencilIcon />
                      {t.chat.reword}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem variant="destructive" onClick={waiting.cancel}>
                      <XIcon />
                      {t.chat.cancelRequest}
                    </ContextMenuItem>
                  </>
                ) : null}
              </>
            }
          />
        )}
        <SentAttachments owner={item} paths={feedback.attachments ?? []} />
        <MessageFooter>
          {number === undefined ? null : <span className="tabular-nums">#{number}</span>}
          {number === undefined ? "" : " · "}
          {Option.match(about, { onNone: () => "", onSome: (name) => `${name} · ` })}
          {clockTime(feedback.at, locale)}
        </MessageFooter>
        {material?.preparing ? (
          <p className="self-end text-xs text-muted-foreground">{t.chat.preparing}</p>
        ) : null}
        {material?.warning === undefined ? null : (
          <p role="alert" className="self-end text-xs text-destructive">
            {t.chat.materialWarning(material.warning)}
          </p>
        )}
      </MessageContent>
    </Message>
  );
}

function RunActions({
  feedback,
  statuses,
  retry,
  actions,
}: {
  feedback: Feedback;
  statuses: ReadonlyArray<AgentStatus> | undefined;
  retry: boolean;
  actions: RequestActions;
}) {
  const none =
    statuses !== undefined && !AGENTS.some(({ agent }) => agentInstalled(statuses, agent));

  const t = useMessages();

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {AGENTS.map(({ agent, label }) => (
        <Button
          key={agent}
          variant="soft"
          pill
          size="xs"
          disabled={!agentInstalled(statuses, agent)}
          onClick={() => actions.run(feedback, agent)}
        >
          {retry ? t.chat.retryWith(label) : t.chat.runWith(label)}
        </Button>
      ))}
      <Button variant="ghost" pill size="xs" onClick={() => actions.copy(feedback)}>
        <ClipboardCopyIcon data-icon="inline-start" />
        {t.chat.copyPrompt}
      </Button>
      {none ? (
        <a href={href("setup")} className="text-xs text-muted-foreground underline">
          {t.chat.connectAgent}
        </a>
      ) : null}
    </div>
  );
}

/** A request lined up behind the item's run: it can still be changed or taken back. */
function Waiting({
  feedback,
  statuses,
  ahead,
  onReword,
  onCancel,
}: {
  feedback: Feedback;
  statuses: ReadonlyArray<AgentStatus> | undefined;
  ahead: number;
  onReword: () => void;
  onCancel: () => void;
}) {
  const t = useMessages();
  const waiting = Option.fromUndefinedOr(feedback.waiting);
  const agent = agentTitle(waiting, t);

  return (
    <>
      <MessageHeader>{answerer(waiting, feedback, statuses, t)}</MessageHeader>
      <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <HourglassIcon className="size-3.5 shrink-0" />
        {t.chat.waiting(agent, ahead)}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button variant="soft" pill size="xs" onClick={onReword}>
          <PencilIcon data-icon="inline-start" />
          {t.chat.reword}
        </Button>
        <Button variant="ghost" pill size="xs" onClick={onCancel}>
          <XIcon data-icon="inline-start" />
          {t.chat.cancelRequest}
        </Button>
      </div>
    </>
  );
}

/** The words of a waiting request, open to change. Enter saves, Esc leaves them as they were. */
function Reword({
  body,
  onSave,
  onCancel,
}: {
  body: string;
  onSave: (body: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState(body);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const next = text.trim();
  const t = useMessages();

  // The user asked to edit it, so the text is where their keys should go.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  function save() {
    if (next === "" || saving) return;

    setSaving(true);
    onSave(next).finally(() => setSaving(false));
  }

  return (
    <div className="flex w-full flex-col gap-1.5">
      <Textarea
        ref={inputRef}
        value={text}
        rows={3}
        aria-label={t.composer.request}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={sendOnEnter({ onEnter: save, onEscape: onCancel })}
      />
      <div className="flex justify-end gap-1.5">
        <Button variant="ghost" pill size="xs" onClick={onCancel}>
          {t.chat.cancel}
        </Button>
        <Button pill size="xs" disabled={next === "" || saving} onClick={save}>
          {t.chat.save}
        </Button>
      </div>
    </div>
  );
}

/** What the agent changed on the canvas for this request, with a one-step undo. */
function CanvasChangeLine({
  item,
  feedback,
  onItem,
}: {
  item: ItemDetail;
  feedback: Feedback;
  onItem: (item: ItemDetail) => void;
}) {
  const t = useMessages().canvasChange;
  const planning = usePlanning();
  const [undoing, setUndoing] = useState(false);
  const record = item.planning?.canvasChanges?.findLast((entry) => entry.feedback === feedback.id);

  if (record === undefined) return null;

  const counts = canvasChangeCounts(record);
  const total = counts.added + counts.changed + counts.removed;
  const skipped = canvasChangeSkipped(record);
  const undone = record.undone !== undefined;

  async function undo() {
    if (undoing || undone) return;
    setUndoing(true);

    try {
      const result = await api.changePlanning(item.id, {
        kind: "canvas-undo",
        feedback: feedback.id,
      });

      if (planning !== undefined) planning.writer.update(result);
      else onItem({ ...item, planning: newestPlanning(item.planning, result) });
    } catch (error) {
      sendFailed(error);
    } finally {
      setUndoing(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <span className="tabular-nums">{t.requestChanged(total)}</span>
      {skipped > 0 ? <span className="tabular-nums">{t.skippedCount(skipped)}</span> : null}
      {undone ? (
        <span>{t.undoneShort}</span>
      ) : (
        <Button variant="ghost" pill size="xs" disabled={undoing} onClick={() => void undo()}>
          {undoing ? <Spinner data-icon="inline-start" /> : null}
          {t.undo}
        </Button>
      )}
    </div>
  );
}
