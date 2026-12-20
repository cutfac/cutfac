import "@xyflow/react/dist/base.css";
import { ReactFlowProvider, useReactFlow } from "@xyflow/react";
import { PauseIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import type { AgentChoice } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import {
  clearCanvasEdit,
  noteCanvasCommitted,
  notePlanningShown,
} from "../../lib/planning-timing.ts";
import type { StorySelection, SubmitStory } from "../../lib/story-machine.ts";
import { timeline, validPlan, type Concept, type StoryTarget } from "../../lib/storyboard.ts";
import { canvasMoves } from "./canvas-board.ts";
import { CanvasFlow } from "./canvas-flow.tsx";
import { buildCanvasNodes, type CanvasFlowNode } from "./canvas-nodes.ts";
import { CanvasToolbar } from "./canvas-toolbar.tsx";
import { useCanvasWindow } from "./canvas-window.tsx";
import { compareView, shownPlan, type BoardPage } from "./creative-page.ts";
import { usePlanning } from "./planning-context.ts";
import { PlanningElapsed } from "./planning-progress.tsx";
import { AreaMark } from "./stage-marks.tsx";
import { StoryNavigation } from "./story-navigation.tsx";
import { StoryPlayer } from "./story-player.tsx";
import { StoryPrompt } from "./story-prompt.tsx";
import { StoryScript } from "./story-script.tsx";
import { useStoryControls, useStorySelection } from "./story-selection.ts";
import { overview as fit, useStoryViewport } from "./story-viewport.ts";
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
  const { creative: c } = useMessages();
  const { show, item, canvas, reload } = usePlanning()!;
  const flow = useReactFlow<CanvasFlowNode>();
  const { state, dispatch, width, height, panButtons } = useStoryControls();
  const [, setRevision] = useState(0);
  const { index } = state.context;
  const submitting = state.matches("submitting");
  const asking = state.matches({ ready: "asking" });
  const marking = state.matches({ ready: "marking" });
  const selecting = asking || marking || submitting;
  const selection = selecting ? state.context.selection : undefined;
  const selectedItems = selecting ? state.context.items : [];
  const editing = state.matches({ ready: "editing" });
  const pan = state.matches({ ready: "panning" });
  const playing = state.matches({ ready: "playing" });
  const previewing = state.context.ends.length > 0;
  const { edit, updated, compare } = page;

  const rawComparing = state.matches({ ready: "comparing" });
  const { comparing, cancel: leaveCompare } = compareView(rawComparing, compare);

  useEffect(() => {
    if (leaveCompare) dispatch({ type: "cancel" });
  }, [leaveCompare, dispatch]);

  const shown = shownPlan(page, rawComparing);
  const beats = timeline(shown.shots);
  const total = beats.at(-1)?.end ?? 0;
  const valid = validPlan(plan);
  const blocked = busy || page.pending || page.queued || submitting || comparing;
  const locked = blocked || previewing || !page.version;
  const moves = canvasMoves({ pan, comparing, editing, previewing, planLocked: locked });
  const cancel = () => dispatch({ type: "cancel" });

  const refresh = () => {
    setRevision((n) => n + 1);
    void reload();
  };

  function choose(target: StoryTarget | undefined) {
    if (!target) {
      cancel();

      return;
    }

    const paint = target.selected.every((n) => !!plan.shots[n - 1]?.frame);
    dispatch({
      type: "select",
      target: paint ? { ...target, styleFrames: true } : target,
      items: [],
    });
  }

  function choosePick(pick: StorySelection | undefined) {
    if (!pick) {
      cancel();

      return;
    }

    const { target, items } = pick;

    if (!target && items.length === 0) {
      cancel();

      return;
    }

    const paint =
      target && items.length === 0
        ? target.selected.every((n) => !!plan.shots[n - 1]?.frame)
        : false;

    if (target)
      dispatch({
        type: "select",
        target: paint ? { ...target, styleFrames: true } : target,
        items,
      });
    else dispatch({ type: "select", items });
  }

  function selectItem(id: string, shift: boolean) {
    const currentTarget = state.context.selection;
    const currentItems = state.context.items;

    if (shift) {
      const items = currentItems.includes(id)
        ? currentItems.filter((entry) => entry !== id)
        : [...currentItems, id];

      if (items.length === 0 && currentTarget === undefined) {
        cancel();

        return;
      }

      if (currentTarget !== undefined) dispatch({ type: "select", target: currentTarget, items });
      else dispatch({ type: "select", items });

      return;
    }

    dispatch({ type: "select", target: undefined, items: [id] });
  }

  const {
    nodes,
    shots,
    boxes,
    active: activeBox,
  } = buildCanvasNodes({
    canvas,
    book: page.book,
    pageKey: page.key,
    plan,
    shown,
    beats,
    editing,
    locked,
    blocked,
    pan,
    comparing,
    previewing,
    updated,
    compare,
    index,
    selection,
    selectedItems,
    selectItem,
    edit,
    choose,
    cancel,
    dispatch,
    change,
    refit: () => void flow.fitView(fit),
  });

  const { events, outline } = useStorySelection(
    blocked || pan,
    selection,
    choose,
    () => dispatch({ type: "mark" }),
    marking,
    false,
    { boxes, active: activeBox, selected: selectedItems, choose: choosePick },
  );

  const revision = page.book.revision;
  const view = useCanvasWindow();

  useLayoutEffect(() => {
    if (revision !== undefined) return notePlanningShown(item.id, revision, nodes.length, view);
  }, [item.id, revision, nodes.length, view]);

  useLayoutEffect(() => {
    noteCanvasCommitted(nodes.length);
  });

  useEffect(() => clearCanvasEdit, []);

  const painted = plan.shots.filter((s) => s.frame).length;

  function styleFrames() {
    const next = plan.shots.findIndex((s) => !s.frame);
    const target = selection ?? { selected: [Math.max(0, next) + 1] as const };
    dispatch({
      type: "select",
      target: { ...target, styleFrames: true },
      items: [],
      ...(selecting && { text: state.context.text }),
    });
  }

  const bounds = useStoryViewport(
    shots,
    nodes.map((node) => node.id),
    width,
    height,
    attachments.length > 0,
  );

  const prompt = (asking || submitting) && (selection || selectedItems.length > 0) && (
    <StoryPrompt
      state={state}
      dispatch={dispatch}
      submit={send}
      attachments={attachments}
      agent={agent}
      blocked={!valid || busy}
      bounds={bounds}
    />
  );

  return (
    <section aria-label={t.board} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <CanvasToolbar
        shown={shown}
        total={total}
        count={beats.length}
        painted={painted}
        valid={valid}
        locked={locked}
        layoutLocked={moves.layoutLocked}
        styleFrames={selection?.styleFrames === true}
        comparing={comparing}
        updated={page.compare !== undefined}
        {...(page.compare !== undefined && { compareKind: page.compare.kind })}
        submitting={submitting}
        previewing={previewing}
        agent={agent}
        onTitle={(title) => change({ ...plan, title })}
        onStyleFrames={styleFrames}
        onToggleCompare={() => (comparing ? cancel() : dispatch({ type: "compare" }))}
        handoff={handoff}
        make={make}
        close={close}
      />
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-3xl border bg-muted/35">
        <div
          className={cn(
            "absolute inset-0 touch-none",
            previewing && "invisible",
            !pan &&
              "[&_.react-flow__pane]:cursor-crosshair [&_[data-story-frame]]:cursor-crosshair",
            pan && "[&_[data-story-frame]]:cursor-grab",
          )}
          inert={previewing}
          aria-hidden={previewing}
          {...events}
        >
          <CanvasFlow
            key={item.id}
            itemId={item.id}
            nodes={nodes}
            plan={plan}
            pan={pan}
            panButtons={panButtons}
            locked={locked}
            editing={editing}
            comparing={comparing}
            previewing={previewing}
            change={change}
            refresh={refresh}
          />
          {outline && <AreaMark box={outline} look="draft" />}
        </div>
        {previewing ? (
          <StoryPlayer beats={beats} blocked={blocked} choose={choose}>
            {prompt}
          </StoryPlayer>
        ) : (
          prompt
        )}
        {page.pending && edit && (
          <output className="absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-popover px-3 py-2 text-sm whitespace-nowrap shadow">
            <Spinner />
            {page.approval ? c.approval : edit.styleFrames ? t.colorCreating : t.revising}
            {page.feedback.run?.status === "running" && <PlanningElapsed />}
            {page.parent && (
              <Button size="xs" variant="quiet" onClick={() => show(page.parent!)}>
                {c.turnBack}
              </Button>
            )}
          </output>
        )}
      </div>
      {state.matches({ ready: "lost" }) && (
        <p role="alert" className="text-center text-sm break-keep">
          {c.lost}
        </p>
      )}
      {edit && !updated && !page.pending && (
        <div className="flex items-center gap-2 text-sm">
          <span>{page.queued ? t.queued : page.question ? c.answer : t.failed}</span>
          {page.parent && (
            <Button size="xs" variant="outline" onClick={() => show(page.parent!)}>
              {c.turnBack}
            </Button>
          )}
          {!page.queued && !page.question && plan === page.base && !busy && (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                dispatch({
                  type: "select",
                  target: {
                    selected: edit.selected,
                    ...(edit.styleFrames && { styleFrames: true }),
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
        {previewing ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={asking || submitting}
            onClick={() => dispatch({ type: playing ? "pause" : "resume" })}
          >
            {playing ? <PauseIcon /> : <PlayIcon />}
            {playing ? t.pause : t.resume}
          </Button>
        ) : (
          <StoryNavigation />
        )}
        <div className="flex items-center gap-1">
          <StoryVoice shot={playing ? beats[index]?.shot : undefined} index={index} />
          <StoryScript
            beats={beats}
            why={shown.why}
            locked={locked}
            choose={(number) => {
              choose({ selected: [number] });
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={previewing ? asking || submitting : !valid || blocked}
            title={t.preview}
            onClick={() =>
              previewing ? cancel() : dispatch({ type: "play", ends: beats.map((b) => b.end) })
            }
          >
            {previewing ? <SquareIcon /> : <PlayIcon />}
            {previewing ? t.stop : t.play}
          </Button>
        </div>
      </div>
      <p className="text-center text-xs break-keep text-muted-foreground">
        {!valid ? t.invalid : previewing ? t.markHere : pan ? t.panHint : t.instructions}
      </p>
    </section>
  );
}
