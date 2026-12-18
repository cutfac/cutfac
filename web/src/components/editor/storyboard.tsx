import { Option } from "effect";
import { ChevronDownIcon, LayersIcon, PanelsTopLeftIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo } from "react";

import type { ReuseMessage } from "@/components/sent-message";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";

import type { AgentChoice, Feedback, ItemDetail, ModelSettings } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import {
  actionFor,
  workTitles,
  creativeWork,
  previousWork,
  type CreativeRequest,
} from "../../lib/creative.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { sendFailed } from "../../lib/notify.ts";
import type { OnRun } from "../../lib/run.ts";
import { productionRequest, type StoryboardEdit } from "../../lib/storyboard.ts";
import { Reply } from "./agent-question.tsx";
import { attachedReferences } from "./attachments.tsx";
import { sendRequest } from "./composer.tsx";
import type { CreativePage } from "./creative-page.ts";

const StoryCanvas = lazy(() => import("./story-canvas.tsx"));

const IdeaCanvas = lazy(() => import("./idea-canvas.tsx"));

const OutlineCanvas = lazy(() => import("./outline-canvas.tsx"));

export function CreativeHistory({ item }: { item: ItemDetail }) {
  const t = useMessages().creative;
  const [, pick] = useSessionField("storyPick");
  const [history] = useSessionField("history");
  const [editing] = useSessionField("caption");
  const records = useMemo(() => previousWork(item.doc.feedback), [item.doc.feedback]);

  if (!records.length) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={history || !!editing}
        title={t.history}
        render={<Button variant="quiet" size="sm" />}
      >
        <LayersIcon />
        <span className="@max-xl/title:sr-only">{t.history}</span>
        <ChevronDownIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-80">
        {records.toReversed().map(({ id, index, kind, title }) => (
          <DropdownMenuItem key={id + ":" + index} onClick={() => pick({ id, index })}>
            <span className="shrink-0 text-xs text-muted-foreground">{t[kind]}</span>
            <span className="truncate">{title}</span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onClick={() => pick(null)}>{t.editor}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Storyboard({
  feedback,
  latest,
  text,
  retry,
}: {
  feedback: Feedback;
  latest: boolean;
  text: string;
  retry: () => void;
}) {
  const { story: t, creative: c } = useMessages();
  const [current, pick] = useSessionField("storyPick");
  const [history] = useSessionField("history");
  const [editing] = useSessionField("caption");
  const result = creativeWork(feedback, text);
  const edit = feedback.storyboard;

  function show(index: number) {
    pick({ id: feedback.id, index });
  }

  if (Option.isNone(result))
    return (
      <>
        <p>{edit ? t.unchanged : c.problem}</p>
        <Button variant="outline" onClick={() => (edit || feedback.creative ? show(0) : retry())}>
          {edit || feedback.creative ? c.open : t.again}
        </Button>
        <details>
          <summary>{t.originalReply}</summary>
          <Reply text={text} />
        </details>
      </>
    );

  const work = result.value;

  const titles = workTitles(work);

  return (
    <div className="grid min-w-0 gap-2">
      <h3 className="flex items-center gap-2 font-medium">
        <PanelsTopLeftIcon className="size-4" />
        {edit ? t.updated(edit.selected.join(", ")) : c[work.kind]}
      </h3>
      {edit && feedback.resolution && feedback.resolution !== "Answered in a later request" && (
        <p className="break-keep text-muted-foreground">{feedback.resolution}</p>
      )}
      {titles.map((title, index) => (
        <div
          key={index}
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-2xl border p-3 has-aria-pressed:border-brand/50"
        >
          <span className="min-w-28 flex-1 wrap-anywhere break-keep">{title}</span>
          <Button
            size="xs"
            variant="secondary"
            aria-pressed={
              current
                ? current.id === feedback.id && current.index === index
                : current !== null && index === 0 && latest
            }
            disabled={history || !!editing}
            onClick={() => show(index)}
          >
            {work.kind === "board" ? t.open : c.open}
          </Button>
        </div>
      ))}
    </div>
  );
}

export function StoryStage({
  page,
  item,
  onItem,
  onRun,
  agent,
  settings,
  busy,
  clear,
  reuse,
}: {
  page: CreativePage;
  item: ItemDetail;
  onItem: (item: ItemDetail) => void;
  onRun: OnRun;
  agent: AgentChoice;
  settings: ModelSettings;
  busy: boolean;
  clear: () => void;
  reuse: ReuseMessage;
}) {
  const { story: t, creative: c } = useMessages();
  const [, setDrafts] = useSessionField("storyDrafts");
  const [, setOutlines] = useSessionField("outlineDrafts");
  const [, pick] = useSessionField("storyPick");
  const [, setTab] = useSessionField("tab");
  const [sending, setSending] = useSessionField("sending");
  const [paths, setPaths] = useSessionField("attachments");
  const [uploading] = useSessionField("uploading");
  const attachments = attachedReferences(item, paths).map((ref) => ref.path);
  const session = useEditorSession();
  const disabled = busy || sending || page.pending;
  const close = () => pick(null);
  useEffect(() => session.player.pause(), [session]);

  async function submit(
    body: string,
    payload: { creative: CreativeRequest } | { storyboard: StoryboardEdit },
  ) {
    if (busy || session.get("sending")) return false;
    const current = session.get("storyPick");
    setSending(true);

    try {
      const sent = await sendRequest(
        item,
        {
          body,
          agent,
          ...settings,
          delivery: "queue",
          ...payload,
          ...("storyboard" in payload && attachments.length && { attachments }),
        },
        (next, id) => {
          onItem(next);

          if ("storyboard" in payload && attachments.length)
            setPaths((existing) => existing.filter((path) => !attachments.includes(path)));

          if (session.get("storyPick") !== current) return;
          pick(
            "creative" in payload && payload.creative.kind === "produce" ? null : { id, index: 0 },
          );
          setTab("chat");
        },
        onRun,
      );

      return sent === "item";
    } finally {
      setSending(false);
    }
  }

  function act(kind: CreativeRequest["kind"], body: string) {
    if (!page.creative) return;

    const avoid =
      kind === "ideas"
        ? previousWork(item.doc.feedback)
            .filter((record) => record.kind === "ideas")
            .map((record) => record.title)
        : [];

    const creative = actionFor(page.creative, kind, avoid);
    void submit(body, { creative }).catch(sendFailed);
  }

  const make = () => act("produce", c.makeBody);
  const board = () => act("board", c.boardBody);

  function content() {
    switch (page.kind) {
      case "waiting":
        return (
          <div className="m-auto grid max-w-sm justify-items-center gap-4 p-6 text-center text-sm">
            {page.pending && <Spinner />}
            <output>
              {page.pending ? c.working[page.creative.kind] : page.queued ? c.wait : c.problem}
            </output>
            {!page.pending && !page.queued && (
              <Button
                disabled={disabled}
                onClick={() =>
                  void submit(page.feedback.body, { creative: page.creative }).catch(sendFailed)
                }
              >
                {c.retry}
              </Button>
            )}
            <Button variant="quiet" onClick={close}>
              {c.editor}
            </Button>
          </div>
        );
      case "ideas":
        return (
          <IdeaCanvas
            key={page.key}
            ideas={page.ideas}
            selected={page.selected}
            disabled={disabled}
            choose={(selected) => pick({ id: page.feedback.id, index: 0, selected })}
            more={() => act("ideas", c.moreBody)}
            develop={() => act("outline", page.selected.length > 1 ? c.blendBody : c.developBody)}
            board={board}
            make={make}
            close={close}
          />
        );
      case "outline":
        return (
          <OutlineCanvas
            key={page.key}
            outline={page.outline}
            change={(next) => setOutlines((previous) => new Map(previous).set(page.key, next))}
            disabled={disabled}
            board={board}
            make={make}
            close={close}
          />
        );
      case "board":
        return (
          <StoryCanvas
            key={page.key}
            plan={page.plan}
            page={page}
            agent={agent}
            busy={busy || sending || uploading > 0}
            attachments={attachments}
            change={(next) => setDrafts((previous) => new Map(previous).set(page.key, next))}
            close={close}
            make={make}
            handoff={() => {
              setTab("chat");
              clear();
              close();
              reuse.current?.(productionRequest(page.plan, t));
            }}
            send={(body, selection) =>
              submit(body, {
                storyboard: { parent: page.feedback.id, plan: page.plan, ...selection },
              })
            }
          />
        );
    }
  }

  return <Suspense fallback={<Spinner className="m-auto" />}>{content()}</Suspense>;
}
