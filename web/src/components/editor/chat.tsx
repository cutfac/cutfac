import { CrosshairIcon, HourglassIcon, PlayIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@/components/ui/message-scroller";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";

import type { Composition } from "../../../../src/core/composition.ts";
import { NO_REVISION, type IfMatch } from "../../../../src/core/itemRevision.ts";
import {
  api,
  ItemDetail,
  type AgentChoice,
  type AgentStatus,
  type Feedback,
  type FollowUp,
  type Media,
} from "../../api.ts";
import { approvalsApi } from "../../approvalsApi.ts";
import { useMessages } from "../../i18n/index.ts";
import { copyPrompt } from "../../lib/clipboard.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { filmStore } from "../../lib/film-store.ts";
import {
  ifMatchOf,
  itemStore,
  StaleWrite,
  StoreUncertain,
  writeItem,
  type Group,
} from "../../lib/item-store.ts";
import type { ModelPicks } from "../../lib/models.ts";
import { sendFailed } from "../../lib/notify.ts";
import { trackLocalSave } from "../../lib/paint-timing.ts";
import {
  chatPrompt,
  inOrder,
  isWaiting,
  linePaused,
  requestNumber,
  savedVersions,
  waitingLine,
} from "../../lib/requests.ts";
import { liveFor, type LiveRun, type OnRun } from "../../lib/run.ts";
import { targetOf, type Target } from "../../lib/target.ts";
import { chatTarget, FocusChatRequest } from "./chat-focus.tsx";
import { Composer, type ComposerProps, editInput, sendRequest } from "./composer.tsx";
import { SectionGrip } from "./dock-grip.tsx";
import type { RequestActions } from "./request-actions.ts";
import { Request } from "./request.tsx";

interface ChatProps {
  film: Composition | undefined;
  item: ItemDetail;
  media: Media | undefined;
  run: LiveRun;
  statuses: ReadonlyArray<AgentStatus> | undefined;
  agent: AgentChoice;
  onAgent: (agent: AgentChoice) => void;
  /** The model and effort picked for each agent. */
  picks: ModelPicks;
  reuse: ComposerProps["reuse"];
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onRun: OnRun;
  /** Show where a past request pointed: its media, its moment, its outline. */
  onShow: (feedback: FollowUp) => void;
  /** Point the composer at a past request's target again, to follow up on it. */
  onRetarget: (target: Target, name?: string) => void;
  /** A comparison opened; the editor's own playback should stop talking over it. */
  onCompare: () => void;
  /** A request's media changed by the user's choice: play the part it was about. */
  onApplied: (feedback: Feedback) => void;
}

/** The conversation with the agent about this item: each request, its run, and its result. */
export function Chat({
  film: liveFilm,
  item,
  media,
  run,
  statuses,
  agent,
  onAgent,
  picks,
  inputRef,
  reuse,
  onRun,
  onShow,
  onRetarget,
  onCompare,
  onApplied,
}: ChatProps) {
  const t = useMessages();
  const session = useEditorSession();
  const [targets] = useState(() => new Map<string, Element>());
  const requests = inOrder(item);
  const line = waitingLine(requests);
  const running = item.running || run.status === "running";
  const busy = running || line.length > 0 || run.sending !== undefined;

  /** How many requests run before a waiting one, counting the run going now. */
  const aheadOf = (feedback: Feedback) => {
    const place = line.indexOf(feedback);

    return place < 0 ? undefined : place + (running ? 1 : 0);
  };

  const point = (target: Target, name?: string) => {
    onRetarget(target, name);
    inputRef.current?.focus();
  };

  function changeFeedback(
    send: (match: IfMatch) => Promise<ItemDetail>,
    onStale: (entries: readonly Feedback[]) => "retry" | "drop" | "notify",
    owns: readonly Group[] = ["item"],
  ) {
    let match = ifMatchOf(item, ["item"]);

    return writeItem(item.id, {
      owns,
      send: () => send(match),
      onStale: (fresh) => {
        match = ifMatchOf(fresh, ["item"]);

        return onStale(fresh.doc.feedback);
      },
    });
  }

  const resolve = (feedback: Feedback) => {
    void changeFeedback(
      (match) => api.resolveFeedback(item.id, feedback.id, t.chat.doneAsIsResolution, match),
      (entries) =>
        entries.some(
          (entry) => entry.id === feedback.id && entry.status === "open" && !entry.decision,
        )
          ? "retry"
          : "drop",
      ["item", "history", "files", "planning"],
    )
      .then((next) => {
        if (next) filmStore(item.id).reload();
      })
      .catch(sendFailed);
  };

  function cancel(feedback?: Feedback) {
    let ids = (feedback ? [feedback] : line).map((entry) => entry.id);

    void changeFeedback(
      (match) =>
        api.cancelWaiting(
          item.id,
          feedback ? { feedbackId: feedback.id } : { feedbackIds: ids },
          match,
        ),
      (entries) => {
        const waiting = new Set(waitingLine(entries).map((entry) => entry.id));
        ids = ids.filter((id) => waiting.has(id));

        return ids.length ? "retry" : "drop";
      },
    ).catch(sendFailed);
  }

  async function decide(
    send: (match: IfMatch) => Promise<ItemDetail>,
    { part = "item", film }: { part?: "item" | "history"; film?: string } = {},
  ) {
    const store = itemStore(item.id);
    const owner = item.doc.created ?? "";

    if (store.missing || (store.data && (store.data.doc.created ?? "") !== owner)) return undefined;

    const ticket = store.ticket();
    const films = filmStore(item.id);
    const seen = films.data;
    let next: ItemDetail | undefined;

    try {
      next = await writeItem(item.id, {
        owns: ["item", "history", "files"],
        send: async () => {
          if (film === undefined && seen === undefined) {
            await films.refresh();

            if (!store.current(ticket)) return undefined;
          }

          const current = seen === undefined ? films.data : seen;
          const token = film ?? (current === null ? NO_REVISION : current?.revision);

          if (token === undefined) throw new StoreUncertain();

          return send({ ...ifMatchOf(item, [part]), film: token });
        },
      });
    } catch (cause) {
      if (cause instanceof StaleWrite) await films.refresh().catch(() => undefined);

      if (!store.current(ticket)) return undefined;
      throw cause;
    }

    if (next) await films.refresh().catch(() => undefined);

    return store.current(ticket) ? next : undefined;
  }

  const applied = (feedback: Feedback) => (next: ItemDetail | undefined) => {
    if (next) onApplied(feedback);
  };

  const actions: RequestActions = {
    film: liveFilm,
    show: onShow,
    reuse,
    point,
    retarget: (feedback) => point(targetOf(feedback, liveFilm), feedback.media),
    compare: onCompare,
    run: (feedback, runner) => {
      if (runner !== agent) onAgent(runner);

      api.runEdit(item.id, feedback.id, runner, picks[runner]).catch(sendFailed);
    },
    copy: (feedback) => {
      copyPrompt(
        requestNumber(item, feedback.id),
        api.editPrompt(item.id, feedback.id).then(({ prompt }) => prompt),
        sendFailed,
      );
    },
    stop: () => {
      api.stopEdit(item.id).catch(sendFailed);
    },
    answer: (approval, answer) =>
      approvalsApi.answer(item.id, approval.id, answer).then(() => undefined),
    reply: (feedback, body) => {
      const file = item.media.find((entry) => entry.name === feedback.media);
      const doc = session.composition;
      const target = targetOf(feedback, doc?.film);

      if (target.lost) {
        toast.warning(t.render.lostSelection);

        return Promise.resolve();
      }

      const revision = doc && doc.film.output === feedback.media ? doc.revision : undefined;

      return sendRequest(
        item,
        editInput(body, agent, picks[agent], file, target, 1, [], "steer", revision),
        undefined,
        onRun,
      )
        .then(() => undefined)
        .catch(sendFailed);
    },
    approve: (feedback) => {
      void decide((match) => api.approveEdit(item.id, feedback.id, match)).catch(sendFailed);
    },
    restore: (feedback) =>
      trackLocalSave(
        decide((match) => api.restoreEdit(item.id, feedback.id, match))
          .then((next) => {
            if (!next) return;
            onApplied(feedback);

            // A request's versions stay, and the row they sit in shows the original is in.
            if (savedVersions(feedback).length === 0)
              toast.success(t.chat.rolledBack(feedback.media));
          })
          .catch(sendFailed),
      ),
    pick: (feedback, variant) =>
      trackLocalSave(
        decide((match) => api.pickVariant(item.id, feedback.id, variant, match))
          .then(applied(feedback))
          .catch(sendFailed),
      ),
    previewPart: (feedback, variant, options) =>
      api.previewMerge(item.id, { feedbackId: feedback.id, variantId: variant.id, ...options }),
    applyPart: (feedback, variant, { choices, split, revision, film }) => {
      const body = {
        feedbackId: feedback.id,
        variantId: variant.id,
        ...(choices !== undefined && { choices }),
        ...(split !== undefined && { split }),
        revision,
      };

      return trackLocalSave(
        decide((match) => api.applyMerge(item.id, body, match), {
          ...(film !== undefined && { film }),
        }).then(applied(feedback), (error) => {
          if (error instanceof StaleWrite) sendFailed(error);
          throw error;
        }),
      );
    },
    backTo: (feedback, version) =>
      trackLocalSave(
        decide((match) => api.restoreVersion(item.id, version.id, match), { part: "history" })
          .then(applied(feedback))
          .catch(sendFailed),
      ),
    reword: (feedback, body) =>
      changeFeedback(
        (match) => api.rewordWaiting(item.id, feedback.id, body, feedback.body, match),
        (entries) =>
          entries.some(
            (entry) => entry.id === feedback.id && isWaiting(entry) && entry.body === feedback.body,
          )
            ? "retry"
            : "notify",
      ).then(() => undefined),
    cancel,
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MessageScrollerProvider autoScroll>
        <MessageScroller className="min-h-0 flex-1">
          <MessageScrollerViewport>
            {/* The content owns its gaps; margins give the messages room at the panel's edges. */}
            <SelectionArea render={<MessageScrollerContent className="mx-4" />}>
              {requests.length === 0 ? (
                <Welcome
                  hasMedia={media !== undefined}
                  scene={item.sequence !== undefined && item.sequence.parent !== item.id}
                />
              ) : (
                requests.map((feedback, index) => (
                  <MessageScrollerItem
                    key={`${item.doc.created ?? ""}:${feedback.id}`}
                    messageId={feedback.id}
                    ref={(node) => chatTarget(targets, feedback.id, node)}
                    className="first:mt-4 last:mb-4"
                  >
                    <Request
                      item={item}
                      feedback={feedback}
                      number={index + 1}
                      ahead={aheadOf(feedback)}
                      live={liveFor(run, feedback)}
                      statuses={statuses}
                      busy={busy}
                      onResolve={resolve}
                      actions={actions}
                    />
                  </MessageScrollerItem>
                ))
              )}
            </SelectionArea>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
        <FollowNewRequests
          count={requests.reduce(
            (count, request) => count + 1 + (request.followUps?.length ?? 0),
            0,
          )}
        />
        <FocusChatRequest targets={targets} />
      </MessageScrollerProvider>
      {linePaused(item, run) ? (
        <Paused
          count={line.length}
          onResume={() => {
            api.continueEdits(item.id).catch(sendFailed);
          }}
          onCancelAll={() => cancel()}
        />
      ) : null}
    </div>
  );
}

type ChatComposerProps = Omit<ComposerProps, "running" | "prompt" | "onStop"> & {
  run: LiveRun;
};

export function ChatComposer({ run, ...props }: ChatComposerProps) {
  const { item } = props;
  const t = useMessages();
  const running = item.running || run.status === "running";

  return (
    <Composer
      {...props}
      running={running}
      prompt={chatPrompt(item, run, props.steering, props.media?.name, t.composer.recommend)}
      onStop={() => {
        api.stopEdit(item.id).catch(sendFailed);
      }}
    />
  );
}

/**
 * The scroller follows new messages only while it is at the end; a request just sent shows even
 * when the chat was scrolled up, as in other chat apps.
 */
function FollowNewRequests({ count }: { count: number }) {
  const { scrollToEnd } = useMessageScroller();
  const seen = useRef(count);

  useEffect(() => {
    if (count > seen.current) scrollToEnd({ behavior: "smooth" });

    seen.current = count;
  }, [count, scrollToEnd]);

  return null;
}

export function Welcome({ hasMedia, scene = false }: { hasMedia: boolean; scene?: boolean }) {
  const t = useMessages();
  const title = scene ? t.scenes.editTitle : hasMedia ? t.chat.editTitle : t.chat.newTitle;
  const body = scene ? t.scenes.editBody : hasMedia ? t.chat.editBody : t.chat.newBody;

  return (
    <Empty className="my-auto select-none">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CrosshairIcon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription className="break-keep">{body}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export function ChatTabs({ details, grip }: { details: boolean; grip: boolean }) {
  const t = useMessages();

  return (
    <div className="flex items-center gap-1 p-2">
      <TabsList className="min-w-0 flex-1">
        <TabsTrigger value="chat">{t.item.chat}</TabsTrigger>
        <TabsTrigger value="details" disabled={!details}>
          {t.item.details}
        </TabsTrigger>
      </TabsList>
      {grip ? <SectionGrip section="chat" /> : null}
    </div>
  );
}

function Paused({
  count,
  onResume,
  onCancelAll,
}: {
  count: number;
  onResume: () => void;
  onCancelAll: () => void;
}) {
  const t = useMessages();

  return (
    <div className="mx-3 flex flex-col gap-2 rounded-5xl bg-card p-3 squircle">
      <p className="flex items-center gap-1.5 text-sm">
        <HourglassIcon className="size-3.5 shrink-0 text-muted-foreground" />
        {t.chat.paused(count)}
      </p>
      <div className="flex gap-1.5">
        <Button pill size="xs" onClick={onResume}>
          <PlayIcon data-icon="inline-start" />
          {t.chat.resume}
        </Button>
        <Button variant="soft" pill size="xs" onClick={onCancelAll}>
          <XIcon data-icon="inline-start" />
          {t.chat.cancelAll}
        </Button>
      </div>
    </div>
  );
}
