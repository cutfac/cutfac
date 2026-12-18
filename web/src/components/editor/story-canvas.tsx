import "@xyflow/react/dist/base.css";
import {
  Background,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewportStore,
  type Viewport,
} from "@xyflow/react";
import {
  HandIcon,
  MaximizeIcon,
  MinusIcon,
  MousePointer2Icon,
  PlayIcon,
  PlusIcon,
  SquareIcon,
  Columns2Icon,
  ListIcon,
  MessageSquarePlusIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import type { AgentChoice } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import type { SubmitStory } from "../../lib/story-machine.ts";
import {
  timeline,
  validPlan,
  type Concept,
  type Shot,
  type StoryTarget,
} from "../../lib/storyboard.ts";
import { CanvasExit, useCanvasWindow } from "./canvas-window.tsx";
import type { BoardPage } from "./creative-page.ts";
import { AreaMark } from "./stage-marks.tsx";
import { StoryPrompt } from "./story-prompt.tsx";
import { useStoryControls, useStorySelection } from "./story-selection.ts";
import { HEIGHT, WIDTH, shotTypes, type ShotNode } from "./story-shot.tsx";
import { StoryVoice } from "./story-voice.tsx";

interface Props {
  page: BoardPage;
  make: () => void;
  plan: Concept;
  change: (next: Concept) => void;
  close: () => void;
  handoff: () => void;
  send: SubmitStory;
  agent: AgentChoice;
  busy: boolean;
  attachments: readonly string[];
}

export default function StoryCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

const fit = { padding: 24, maxZoom: 1.2 };

const GAP = 36;

function columnsFor(count: number, width: number, height: number) {
  let columns = 1;
  let best = 0;

  for (let n = 1; n <= count; n++) {
    const rows = Math.ceil(count / n);

    const zoom = Math.min(
      (width - 2 * fit.padding) / (n * (WIDTH + GAP) - GAP),
      (height - 2 * fit.padding) / (rows * (HEIGHT + GAP) - GAP),
      fit.maxZoom,
    );

    if (zoom > best) {
      best = zoom;
      columns = n;
    }
  }

  return columns;
}

function Canvas({
  plan,
  page,
  close,
  send,
  change,
  handoff,
  make,
  agent,
  busy,
  attachments,
}: Props) {
  const t = useMessages().story;
  const { creative: c, composer } = useMessages();
  const flow = useReactFlow<ShotNode>();
  const { state, dispatch, width, height, panButtons } = useStoryControls(fit);
  const { document } = useCanvasWindow();
  const list = state.matches({ ready: "script" });
  const { index } = state.context;
  const submitting = state.matches("submitting");
  const asking = state.matches({ ready: "asking" });
  const marking = state.matches({ ready: "marking" });
  const selection = asking || marking || submitting ? state.context.selection : undefined;
  const editing = state.matches({ ready: "editing" });
  const pan = state.matches({ ready: "panning" });
  const playing = state.matches({ ready: "playing" });
  const comparing = state.matches({ ready: "comparing" });
  const { edit, updated } = page;
  const shown = comparing && edit ? edit.plan : plan;
  const beats = timeline(shown.shots);
  const total = beats.at(-1)!.end;
  const columns = columnsFor(beats.length, width, height);
  const valid = validPlan(plan);
  const blocked = busy || page.pending || submitting || comparing;
  const locked = blocked || playing;
  const cancel = () => dispatch({ type: "cancel" });

  function choose(target: StoryTarget | undefined) {
    if (!target) {
      cancel();

      return;
    }

    if (flow.getZoom() < 0.65 && target.selected.length === 1) focus(target.selected[0]);
    dispatch({ type: "select", target });
  }

  const { events, outline } = useStorySelection(
    blocked || pan,
    selection,
    choose,
    () => dispatch({ type: "mark" }),
    marking,
  );

  function focus(number: number) {
    void flow.fitView({ nodes: [{ id: String(number) }], padding: 30, maxZoom: 1.45 });
  }

  const startView = useRef<{ viewport: Viewport; width: number; height: number } | null>(null);
  const idle = state.matches({ ready: "idle" });

  const frameBeat = useEffectEvent(() => {
    if (playing) {
      startView.current ??= { viewport: flow.getViewport(), width, height };
      focus(index + 1);

      return;
    }

    if (!idle || !startView.current) return;
    const previous = startView.current;
    startView.current = null;

    if (width === previous.width && height === previous.height)
      void flow.setViewport(previous.viewport);
    else void flow.fitView(fit);
  });

  useEffect(() => frameBeat(), [index, playing, idle]);

  useEffect(() => {
    if (!playing) return;

    const stop = () => {
      if (document.hidden) dispatch({ type: "cancel" });
    };

    document.addEventListener("visibilitychange", stop);

    return () => document.removeEventListener("visibilitychange", stop);
  }, [document, playing, dispatch]);

  function direct(i: number) {
    dispatch({ type: "edit", index: i });
    focus(i + 1);
  }

  function insert(i: number) {
    const blank: Shot = { seconds: 2, sketch: "", visual: "", line: "", purpose: "" };
    change({ ...plan, shots: plan.shots.toSpliced(i + 1, 0, blank) });
    direct(i + 1);
  }

  const nodes: ShotNode[] = beats.map(({ start, end, shot }, i) => {
    const number = i + 1;

    const changed =
      edit?.plan.shots.length === shown.shots.length && edit.selected.includes(number);

    const active = playing
      ? index === i
      : selection
        ? selection.selected.includes(number)
        : changed && (!updated || comparing);

    return {
      id: String(number),
      type: "shot",
      position: { x: (i % columns) * (WIDTH + GAP), y: Math.floor(i / columns) * (HEIGHT + GAP) },
      width: WIDTH,
      height: HEIGHT,
      data: {
        number,
        shot,
        start,
        end,
        active,
        changed: changed && updated && !comparing,
        editing: editing && index === i,
        locked,
        only: beats.length === 1,
        next: number < beats.length && number % columns !== 0,
        region: active && !playing ? (selection ? selection.region : edit?.region) : undefined,
        choose: () => {
          if (!blocked) choose({ selected: [number] });
        },
        edit: () => (editing && index === i ? cancel() : direct(i)),
        update: (patch: Partial<Shot>) =>
          change({ ...plan, shots: plan.shots.with(i, { ...shot, ...patch }) }),
        insert: () => insert(i),
        remove: () => {
          change({ ...plan, shots: plan.shots.toSpliced(i, 1) });
          cancel();
          void flow.fitView(fit);
        },
      },
    };
  });

  return (
    <section aria-label={t.board} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          className="min-w-24 flex-1"
          aria-label={t.name}
          value={shown.title}
          title={shown.why}
          disabled={locked}
          onChange={(e) => change({ ...plan, title: e.target.value })}
        />
        <span className="px-1 text-xs text-muted-foreground tabular-nums">
          {total}
          {t.seconds} · {beats.length}
          {t.shots}
        </span>
        {updated && (
          <Button
            size="sm"
            variant={comparing ? "secondary" : "ghost"}
            aria-pressed={comparing}
            disabled={submitting}
            onClick={() => (comparing ? cancel() : dispatch({ type: "compare" }))}
          >
            <Columns2Icon />
            {comparing ? t.after : t.compare}
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={locked || !valid}
          aria-label={t.handoff}
          title={t.handoff}
          onClick={handoff}
        >
          <MessageSquarePlusIcon />
        </Button>
        <Button size="sm" disabled={locked || !valid} title={c.handoff} onClick={make}>
          {agent === "queue" ? composer.queue : c.make}
        </Button>
        <CanvasExit close={close} />
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-3xl border bg-muted/35">
        <div
          className={cn(
            "absolute inset-0 touch-none",
            !pan &&
              "[&_.react-flow__pane]:cursor-crosshair [&_[data-story-frame]]:cursor-crosshair",
            pan && "[&_[data-story-frame]]:cursor-grab",
          )}
          {...events}
        >
          <ReactFlow<ShotNode>
            nodes={nodes}
            nodeTypes={shotTypes}
            noWheelClassName="overflow-y-auto"
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable={false}
            elementsSelectable={false}
            deleteKeyCode={null}
            selectionKeyCode={null}
            panActivationKeyCode={null}
            panOnDrag={pan || panButtons}
            zoomOnDoubleClick={false}
            fitView
            fitViewOptions={fit}
            minZoom={0.12}
            maxZoom={2.5}
          >
            <Background
              gap={22}
              size={1.2}
              color="var(--muted-foreground)"
              className="opacity-35"
            />
          </ReactFlow>
          {outline && <AreaMark box={outline} look="draft" />}
        </div>
        {(asking || submitting) && selection && (
          <StoryPrompt
            state={state}
            dispatch={dispatch}
            submit={send}
            attachments={attachments}
            agent={agent}
            blocked={!valid || busy}
            bounds={flow.getNodesBounds(selection.selected.map(String))}
          />
        )}
        {page.pending && edit && (
          <output className="absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-popover px-3 py-2 text-sm whitespace-nowrap shadow">
            <Spinner />
            {t.revising}
          </output>
        )}
      </div>
      {edit && !updated && !page.pending && (
        <div className="flex items-center gap-2 text-sm">
          <span>{page.queued ? t.queued : t.failed}</span>
          {!page.queued && plan === page.base && !busy && (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                dispatch({
                  type: "select",
                  target: {
                    selected: edit.selected,
                    ...(edit.region && { region: edit.region }),
                    ...(edit.subjects && { subjects: edit.subjects }),
                  },
                  text: page.feedback.body,
                })
              }
            >
              {t.retryEdit}
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button
            size="icon-sm"
            variant={!pan ? "secondary" : "ghost"}
            aria-pressed={!pan}
            aria-label={t.select}
            title={t.select}
            disabled={submitting}
            onClick={cancel}
          >
            <MousePointer2Icon />
          </Button>
          <Button
            size="icon-sm"
            variant={pan ? "secondary" : "ghost"}
            aria-pressed={pan}
            aria-label={t.pan}
            title={t.pan}
            disabled={submitting}
            onClick={() => (pan ? cancel() : dispatch({ type: "pan" }))}
          >
            <HandIcon />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t.zoomOut}
            title={t.zoomOut}
            onClick={() => void flow.zoomOut()}
          >
            <MinusIcon />
          </Button>
          <Zoom />
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t.zoomIn}
            title={t.zoomIn}
            onClick={() => void flow.zoomIn()}
          >
            <PlusIcon />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t.fit}
            title={t.fit}
            onClick={() => void flow.fitView(fit)}
          >
            <MaximizeIcon />
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <StoryVoice shot={playing ? beats[index]?.shot : undefined} index={index} />
          <Dialog
            open={list}
            onOpenChange={(open) => (open ? dispatch({ type: "script" }) : cancel())}
          >
            <DialogTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t.all}
                  title={t.all}
                  disabled={locked}
                />
              }
            >
              <ListIcon />
            </DialogTrigger>
            {list && (
              <DialogContent
                container={document.body}
                className="max-h-[86dvh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-3xl"
              >
                <DialogTitle>{t.all}</DialogTitle>
                <div className="overflow-auto">
                  {beats.map(({ shot, start, end }, i) => (
                    <button
                      key={i}
                      className="grid w-full grid-cols-[6rem_1fr_1fr] gap-3 border-t py-3 text-left wrap-anywhere hover:bg-muted"
                      onClick={() => {
                        focus(i + 1);
                        choose({ selected: [i + 1] });
                      }}
                    >
                      <span className="tabular-nums">
                        {start}–{end}
                        {t.seconds}
                      </span>
                      <span>{shot.line || "—"}</span>
                      <span>{shot.visual}</span>
                    </button>
                  ))}
                </div>
              </DialogContent>
            )}
          </Dialog>
          <Button
            size="sm"
            variant="outline"
            disabled={!valid || submitting}
            title={t.preview}
            onClick={() =>
              playing ? cancel() : dispatch({ type: "play", ends: beats.map((b) => b.end) })
            }
          >
            {playing ? <SquareIcon /> : <PlayIcon />}
            {playing ? t.stop : t.play}
          </Button>
        </div>
      </div>
      <p className="text-center text-xs break-keep text-muted-foreground">
        {!valid ? t.invalid : playing ? t.preview : pan ? t.panHint : t.instructions}
      </p>
    </section>
  );
}

function Zoom() {
  const zoom = useViewportStore((s) => s.transform[2]);

  return <span className="w-11 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>;
}
