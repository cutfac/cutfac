import { Option } from "effect";
import { CrosshairIcon, HourglassIcon, PencilIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { SentMessage } from "@/components/sent-message";
import { Button } from "@/components/ui/button";
import { ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { Message, MessageContent, MessageFooter, MessageHeader } from "@/components/ui/message";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { sendOnEnter } from "@/lib/utils";

import { api, type AgentStatus, type Feedback, type FollowUp, type ItemDetail } from "../../api.ts";
import { useLocale, useMessages } from "../../i18n/index.ts";
import { canvasChangeCounts, skippedCounts } from "../../lib/canvas-change.ts";
import { isPlanning, newestPlanning } from "../../lib/creative.ts";
import { agentTitle, answerer } from "../../lib/models.ts";
import { sendFailed } from "../../lib/notify.ts";
import {
  asksUser,
  hasResult,
  materialState,
  runOffer,
  type MaterialState,
} from "../../lib/requests.ts";
import { closingReply, runView, type LiveRun } from "../../lib/run.ts";
import { describeRequestTarget, isEmptyTarget, targetOf } from "../../lib/target.ts";
import { clockTime } from "../../lib/time.ts";
import { SentAttachments } from "./attachments.tsx";
import { usePlanning } from "./planning-context.ts";
import { PointerChips } from "./pointer-chips.tsx";
import { ProductionPlan } from "./production-plan.tsx";
import type { RequestActions } from "./request-actions.ts";
import { RequestOffer } from "./request-offer.tsx";
import { namedFile, Outcome, Result } from "./request-outcome.tsx";
import { RunReport } from "./run-report.tsx";
import { Storyboard } from "./storyboard.tsx";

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
  /** Another run on the item is live, a request waits in line, or a request is being sent. */
  busy: boolean;
  /** The user accepts what the request already made, marking it resolved. */
  onResolve: (feedback: Feedback) => void;
  actions: RequestActions;
}

export function Request({
  item,
  feedback,
  number,
  ahead,
  live,
  statuses,
  busy,
  onResolve,
  actions,
}: RequestProps) {
  const [rewording, setRewording] = useState(false);
  const state = runView(feedback.run, live, item.running);
  const result = hasResult(item, feedback, state.running);
  const open = feedback.status === "open" && feedback.decision === undefined;
  const asks = asksUser(item, feedback, state);
  const offer = runOffer(feedback, state, result, asks, item.history, busy);
  const material = materialState(feedback, open);

  const versions =
    item.planning?.versions.filter((v) => v.feedbackId === feedback.id && !v.manual) ?? [];

  const planned = versions.length > 0;
  const replied = planned || Option.isSome(closingReply(state.steps, state.reply).reply);

  const planReply =
    planned ||
    (!asks &&
      feedback.canvas === undefined &&
      isPlanning(feedback) &&
      Option.contains(state.status, "done"));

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
              <RequestOffer
                feedback={feedback}
                statuses={statuses}
                offer={offer}
                onResolve={onResolve}
                actions={actions}
              />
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
  feedback: FollowUp & Pick<Feedback, "canvas" | "creative" | "shot" | "storyboard" | "variants">;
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
                t.strip.cutsLabel(cut),
              )}
            </span>
          </Button>
        )}
        {children ?? (
          <SentMessage
            body={feedback.body}
            versions={feedback.variants?.wanted}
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
        {feedback.pointers?.length ? (
          <div className="flex justify-end *:justify-end">
            <PointerChips pointers={feedback.pointers} seen={feedback.pointerObservations ?? []} />
          </div>
        ) : null}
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
  const wanted = feedback.variants?.wanted;

  return (
    <>
      <MessageHeader>{answerer(waiting, feedback, statuses, t)}</MessageHeader>
      <div className="flex flex-wrap items-center gap-1.5">
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <HourglassIcon className="size-3.5 shrink-0" />
          {t.chat.waiting(agent, ahead)}
        </p>
        {wanted !== undefined && wanted > 1 ? (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
            {t.chat.versionsRequested(wanted)}
          </span>
        ) : null}
      </div>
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
  const { stale, repeated } = skippedCounts(record);
  const undone = record.undone !== undefined;

  if (total === 0 && stale === 0 && repeated === 0) return null;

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
      {total > 0 ? <span className="tabular-nums">{t.requestChanged(total)}</span> : null}
      {stale > 0 ? <span className="tabular-nums">{t.skippedCount(stale)}</span> : null}
      {repeated > 0 ? <span className="tabular-nums">{t.repeatedNotes(repeated)}</span> : null}
      {total > 0 && undone ? <span>{t.undoneShort}</span> : null}
      {total > 0 && !undone ? (
        <Button variant="ghost" pill size="xs" disabled={undoing} onClick={() => void undo()}>
          {undoing ? <Spinner data-icon="inline-start" /> : null}
          {t.undo}
        </Button>
      ) : null}
    </div>
  );
}
