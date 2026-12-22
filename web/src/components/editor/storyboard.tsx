import { CheckIcon, ChevronDownIcon, LayersIcon, PanelsTopLeftIcon, RowsIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";

import { planTitle, type PlanVersion } from "../../../../src/core/planning.ts";
import { canvasOf, rowsOf } from "../../../../src/core/planningCanvas.ts";
import { planComment } from "../../../../src/core/planningResult.ts";
import type { Feedback, ItemDetail } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { historyLabel, previousWork } from "../../lib/creative.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { errorText, sendFailed } from "../../lib/notify.ts";
import { replyText } from "../../lib/reply-emphasis.ts";
import { shotNumbers, type StoryPick } from "../../lib/storyboard.ts";
import { Reply } from "./agent-question.tsx";
import { openHistoryVersion } from "./canvas-nodes.ts";
import { useCanvasDetach, useCanvasWindow } from "./canvas-window.tsx";
import { usePlanning } from "./planning-context.ts";
import { PlanningProgress } from "./planning-progress.tsx";
import { PlanningBar, ProductionDialog } from "./planning-tools.tsx";

const StoryCanvas = lazy(() => import("./story-canvas.tsx"));

const IdeaCanvas = lazy(() => import("./idea-canvas.tsx"));

const OutlineCanvas = lazy(() => import("./outline-canvas.tsx"));

export function CreativeHistory({ item }: { item: ItemDetail }) {
  const t = useMessages().creative;
  const session = useEditorSession();
  const detach = useCanvasDetach();
  const [history] = useSessionField("history");
  const [editing] = useSessionField("caption");

  const records = useMemo(
    () => previousWork(item.doc.feedback, item.planning),
    [item.doc.feedback, item.planning],
  );

  const rowVersions = useMemo(() => {
    const planning = item.planning;

    return new Set(
      planning === undefined ? [] : rowsOf(canvasOf(planning)).map((row) => row.version),
    );
  }, [item.planning]);

  if (item.planningError)
    return (
      <span
        title={errorText(item.planningError)}
        role="alert"
        className="max-w-52 truncate text-xs text-destructive"
      >
        {t.unreadable}
      </span>
    );

  if (!records.length) return null;

  const numbers = new Map(records.map((record, i) => [record.version, i + 1]));

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={history || !!editing}
        title={t.history}
        render={<Button variant="quiet" size="sm" />}
      >
        <LayersIcon />
        <span className="@max-5xl/title:sr-only">{t.history}</span>
        <ChevronDownIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-80">
        {records.toReversed().map((record, i) => {
          const number = records.length - i;
          const parent = record.parent === undefined ? undefined : numbers.get(record.parent);

          return (
            <DropdownMenuItem
              key={record.version}
              onClick={() => {
                openHistoryVersion(session, record);
                detach?.reveal();
              }}
            >
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {historyLabel(record, number, parent, t)}
              </span>
              {rowVersions.has(record.version) && (
                <span title={t.onCanvasRow} className="inline-flex shrink-0 text-muted-foreground">
                  <RowsIcon className="size-3" aria-label={t.onCanvasRow} />
                </span>
              )}
              <span className="truncate">{record.title}</span>
              {record.version === item.planning?.current && (
                <CheckIcon className="ml-auto" aria-label={t.current} />
              )}
            </DropdownMenuItem>
          );
        })}
        {!detach?.detached && (
          <DropdownMenuItem onClick={() => session.set("storyPick", null)}>
            {t.editor}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Storyboard({
  feedback,
  latest,
  versions,
  text,
  retry,
}: {
  feedback: Feedback;
  latest: boolean;
  versions: readonly PlanVersion[];
  text: string;
  retry: () => void;
}) {
  const { story: t, creative: c } = useMessages();
  const [current, setPick] = useSessionField("storyPick");
  const detach = useCanvasDetach();
  const [history] = useSessionField("history");
  const [editing] = useSessionField("caption");
  const edit = feedback.storyboard;
  const first = versions[0];
  const comment = planComment(text);

  function pick(next: StoryPick) {
    setPick(next);
    detach?.reveal();
  }

  if (!first)
    return (
      <>
        <p>{edit ? t.unchanged : c.problem}</p>
        <Button
          variant="outline"
          onClick={() =>
            edit || feedback.creative ? pick({ id: feedback.id, index: 0 }) : retry()
          }
        >
          {edit || feedback.creative ? c.open : t.again}
        </Button>
        <details>
          <summary>{t.originalReply}</summary>
          <Reply text={replyText(text)} />
        </details>
      </>
    );

  return (
    <div className="grid min-w-0 gap-2">
      <h3 className="flex items-center gap-2 font-medium">
        <PanelsTopLeftIcon className="size-4" />
        {edit
          ? edit.styleFrames
            ? t.colorResult(shotNumbers(edit.selected))
            : t.updated(shotNumbers(edit.selected))
          : c[first.value.kind]}
      </h3>
      {comment && <Reply text={replyText(comment)} />}
      {versions.map((v) => (
        <div
          key={v.id}
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-2xl border p-3 has-aria-pressed:border-brand/50"
        >
          <span className="min-w-28 flex-1 wrap-anywhere break-keep">{planTitle(v.value)}</span>
          <Button
            size="xs"
            variant="secondary"
            aria-pressed={
              current
                ? current.id === feedback.id &&
                  current.index === v.index &&
                  (!current.version || current.version === v.id)
                : current !== null && v.index === 0 && latest
            }
            disabled={history || !!editing}
            onClick={() => pick({ id: feedback.id, index: v.index, version: v.id })}
          >
            {v.value.kind === "board" ? t.open : c.open}
          </Button>
        </div>
      ))}
    </div>
  );
}

export function StoryStage() {
  const { creative: c } = useMessages();

  const { page, agent, disabled, close, make, act, revise, change, attachments } = usePlanning()!;

  const session = useEditorSession();
  const docked = useCanvasWindow() === window;
  const [custom, setCustom] = useState(false);

  useEffect(() => {
    if (docked) session.player.pause();
  }, [session, docked]);

  const produce = () => void make().catch(sendFailed);
  const board = () => void act("board", c.boardBody).catch(sendFailed);

  function content() {
    switch (page.kind) {
      case "waiting":
        return <PlanningProgress />;
      case "ideas":
        return (
          <IdeaCanvas
            ideas={page.ideas}
            recommendation={page.recommendation}
            selected={page.selected}
            disabled={disabled}
            choose={(selected) => change({ kind: "ideas", selected })}
            more={() => void act("ideas", c.moreBody).catch(sendFailed)}
            develop={() =>
              void act("outline", page.selected.length > 1 ? c.blendBody : c.developBody).catch(
                sendFailed,
              )
            }
            board={board}
            make={produce}
            close={close}
          />
        );
      case "outline":
        return (
          <OutlineCanvas
            outline={page.outline}
            change={(outline) => change({ kind: "outline", outline })}
            disabled={disabled}
            board={board}
            make={produce}
            close={close}
          />
        );
      case "blank":
      case "board":
        return (
          <StoryCanvas
            plan={page.kind === "board" ? page.plan : undefined}
            page={page}
            agent={agent}
            busy={disabled}
            attachments={attachments}
            change={(plan) => change({ kind: "board", plan })}
            close={close}
            make={produce}
            handoff={() => setCustom(true)}
            send={revise}
          />
        );
    }
  }

  return (
    <Suspense fallback={<Spinner className="m-auto" />}>
      {page.version && (page.kind === "ideas" || page.kind === "outline") && <PlanningBar />}
      {content()}
      {custom && <ProductionDialog close={() => setCustom(false)} />}
    </Suspense>
  );
}
