import "@xyflow/react/dist/base.css";
import { ReactFlowProvider, useReactFlow } from "@xyflow/react";
import { Option } from "effect";
import { useEffect, useEffectEvent, useLayoutEffect, useState, type ComponentProps } from "react";
import { toast } from "sonner";

import { DropOutline } from "@/components/item-pointer-provider";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import type { AgentChoice } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { useCanvasPaletteHost } from "../../lib/canvas-commands.ts";
import { canvasHint, hasSelectedBefore, rememberSelection } from "../../lib/canvas-hint.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import {
  clearCanvasEdit,
  noteCanvasCommitted,
  notePlanningShown,
} from "../../lib/planning-timing.ts";
import { usePlayingCut } from "../../lib/playing-cut.ts";
import type { SubmitStory } from "../../lib/story-machine.ts";
import { timeline, validPlan, type Concept } from "../../lib/storyboard.ts";
import { CanvasBar } from "./canvas-bar.tsx";
import { canvasBounds, canvasMoves, occupiedBoxes } from "./canvas-board.ts";
import { CanvasFlow, useCanvasDrag } from "./canvas-flow.tsx";
import { buildCanvasNodes, type CanvasFlowNode } from "./canvas-nodes.ts";
import { CanvasPalette } from "./canvas-palette.tsx";
import { CanvasTools } from "./canvas-tools.tsx";
import { useCanvasWindow } from "./canvas-window.tsx";
import { compareView, shownPlan, type BlankPage, type BoardPage } from "./creative-page.ts";
import type { FigureGestureContext } from "./figures/figure-contract.ts";
import { selectionTarget } from "./figures/figure-targets.ts";
import { figureTools } from "./figures/figure-tools.ts";
import { useFigureGestures } from "./figures/use-figure-gestures.ts";
import { PendingPointers, usePendingPointerDrop } from "./pending-pointers.tsx";
import { usePlanning } from "./planning-context.ts";
import { PlanningElapsed } from "./planning-progress.tsx";
import { AreaMark } from "./stage-marks.tsx";
import { useStoryInteraction } from "./story-interaction.tsx";
import { StoryPlayer } from "./story-player.tsx";
import { StoryPrompt } from "./story-prompt.tsx";
import { StoryScript } from "./story-script.tsx";
import {
  cutAt,
  useBoardSelection,
  usePaneEvents,
  useStoryControls,
  useStorySelection,
} from "./story-selection.ts";
import { ShowCutFigures } from "./story-shot.tsx";
import { overviewViewport, useStoryViewport } from "./story-viewport.ts";
import { useCanvasAdd } from "./use-canvas-add.ts";

const noCuts: Concept = { title: "", why: "", shots: [] };

interface Props {
  page: BoardPage | BlankPage;
  make: () => void;
  plan: Concept | undefined;
  change: (next: Concept) => void;
  close: () => void;
  handoff: () => void;
  send: SubmitStory;
  agent: AgentChoice;
  busy: boolean;
  attachments: readonly string[];
}

export default function StoryCanvas(props: Props) {
  const { item } = usePlanning()!;

  return (
    <ReactFlowProvider key={JSON.stringify([item.id, props.page.key])}>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

interface PaneProps extends Omit<ComponentProps<typeof CanvasFlow>, "scene" | "boxes"> {
  board: ReturnType<typeof buildCanvasNodes>;
  context: Omit<FigureGestureContext, "canvasFigures" | "targets">;
  marking: ReturnType<typeof useStorySelection>;
  hint: boolean;
}

function CanvasPane({ board, context, marking, hint, ...flow }: PaneProps) {
  const scene = useCanvasDrag(board, context.selected);

  const gestures = useFigureGestures({
    ...context,
    canvasFigures: scene.figures,
    targets: scene.targets,
  });

  const events = usePaneEvents(marking.events, gestures, flow.pan);

  return (
    <div
      data-story-pane
      className={cn(
        "absolute inset-0 touch-none",
        hint ? "[&_.bottom.center]:mb-24!" : "[&_.bottom.center]:mb-16!",
        flow.previewing && "invisible",
        !flow.pan &&
          "[&_.react-flow__pane]:cursor-crosshair [&_[data-story-frame]]:cursor-crosshair",
        flow.pan && "[&_[data-story-frame]]:cursor-grab",
      )}
      inert={flow.previewing}
      aria-hidden={flow.previewing}
      {...events}
    >
      <CanvasFlow {...flow} scene={scene} boxes={board.boxes} />
      {marking.outline && <AreaMark box={marking.outline} look="draft" />}
    </div>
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
  const { story: t, creative: c, canvasFigures, pointers: labels } = useMessages();

  const { show, item, canvas, reload, commitCanvas, updateShot, setCutLock, cutEditing } =
    usePlanning()!;

  const playingCutId = usePlayingCut(item.id);
  const flow = useReactFlow<CanvasFlowNode>();
  const { state, dispatch, width, height, panButtons } = useStoryControls();
  const { jumpSelect } = useStoryInteraction();
  const [pointers] = useSessionField("pointers");
  const [, setRevision] = useState(0);
  const [palette, setPalette] = useState(false);
  const [spacePan, setSpacePan] = useState(false);
  const [selectedBefore, setSelectedBefore] = useState(() => hasSelectedBefore());
  const view = useCanvasWindow();
  const openLocal = () => setPalette(true);
  useCanvasPaletteHost(view, openLocal);

  const { index } = state.context;
  const submitting = state.matches("submitting");
  const asking = state.matches({ ready: "asking" });
  const marking = state.matches({ ready: "marking" });
  const selecting = asking || marking || submitting;
  const selection = selecting ? state.context.selection : undefined;
  const selectedItems = selecting ? state.context.items : [];
  const selected = !!selection || selectedItems.length > 0;
  const editing = state.matches({ ready: "editing" });
  const previewing = state.context.ends.length > 0;
  const pan = state.matches({ ready: "panning" }) || (spacePan && !previewing);

  const { edit, updated, compare } =
    page.kind === "board" ? page : { edit: undefined, updated: false, compare: undefined };

  const rawComparing = state.matches({ ready: "comparing" });
  const { comparing, cancel: leaveCompare } = compareView(rawComparing, compare);

  if (selected && !selectedBefore) setSelectedBefore(true);

  useEffect(() => {
    if (selectedBefore) rememberSelection();
  }, [selectedBefore]);

  useEffect(() => {
    if (leaveCompare) dispatch({ type: "cancel" });
  }, [leaveCompare, dispatch]);

  const shown = shownPlan(page, rawComparing);
  const beats = shown ? timeline(shown.shots) : [];
  const total = beats.at(-1)?.end ?? 0;
  const valid = page.kind === "board" && validPlan(page.plan);
  const blocked = busy || page.pending || page.queued || submitting || comparing;
  const stage = usePendingPointerDrop(item.id, !blocked && !previewing);
  const locked = blocked || previewing || !page.version;
  const cutLocked = locked || !cutEditing;
  const moves = canvasMoves({ pan, comparing, editing, previewing, planLocked: locked });
  const cancel = () => dispatch({ type: "cancel" });

  useLayoutEffect(() => {
    figureTools.reset();

    return figureTools.reset;
  }, []);

  const lockCuts = useEffectEvent(setCutLock);

  useLayoutEffect(() => lockCuts(locked), [locked]);

  useLayoutEffect(() => () => lockCuts(false), []);

  const refresh = () => {
    setRevision((n) => n + 1);
    void reload();
  };

  const { choose, choosePick, selectItem, select, cutSelected } = useBoardSelection(
    page.key,
    plan ?? noCuts,
    canvas,
    { target: selection, items: selectedItems },
    dispatch,
  );

  const board = buildCanvasNodes({
    playingCutId,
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
    refit: () => void flow.setViewport(overviewViewport(all, width, height)),
  });

  const { nodes, shots, boxes, active: activeBox } = board;
  const all = canvasBounds(activeBox ? occupiedBoxes(boxes, activeBox) : boxes);

  const mark = useStorySelection(
    blocked || pan,
    selection,
    choose,
    () => dispatch({ type: "mark" }),
    marking,
    false,
    { boxes, active: activeBox, selected: selectedItems, choose: choosePick },
  );

  const revision = page.book.revision;
  // A defined id keeps the placement helper from reserving space for a temporary row.
  const add = useCanvasAdd(boxes, activeBox ?? { id: page.key, x: 0, y: 0, count: 0 });

  const hint =
    page.kind === "blank"
      ? Option.none<never>()
      : canvasHint({
          valid,
          previewing,
          pan,
          hasRows: boxes.some((box) => box.kind === "row"),
          selectedBefore,
        });

  useLayoutEffect(() => {
    if (revision !== undefined) return notePlanningShown(item.id, revision, nodes.length, view);
  }, [item.id, revision, nodes.length, view]);

  useLayoutEffect(() => {
    noteCanvasCommitted(nodes.length);
  });

  useEffect(() => clearCanvasEdit, []);

  const painted = plan?.shots.filter((s) => s.frame).length ?? 0;

  function styleFrames() {
    if (!plan) return;
    const next = plan.shots.findIndex((s) => !s.frame);

    const target = selection?.figures
      ? { selected: selection.selected }
      : (selection ?? { selected: [Math.max(0, next) + 1] as const });

    const jump = jumpSelect ?? dispatch;
    jump({
      type: "select",
      target: { ...target, styleFrames: true },
      items: [],
      ...(selecting && { text: state.context.text }),
    });
  }

  const bounds = useStoryViewport(
    shots,
    nodes.map((node) => node.id),
    boxes,
    all,
    width,
    height,
    attachments.length > 0 || pointers.length > 0,
  );

  const prompt = (asking || submitting) && selected && (
    <StoryPrompt
      state={state}
      dispatch={dispatch}
      submit={send}
      attachments={attachments}
      agent={agent}
      blocked={(page.kind === "board" && !valid) || busy}
      bounds={bounds}
      boxes={boxes}
    />
  );

  return (
    <section
      data-story-canvas
      aria-label={t.board}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
    >
      <CanvasBar
        total={total}
        count={beats.length}
        painted={painted}
        valid={valid}
        locked={locked}
        comparing={comparing}
        updated={compare !== undefined}
        {...(compare !== undefined && { compareKind: compare.kind })}
        submitting={submitting}
        previewing={previewing}
        agent={agent}
        onToggleCompare={() => (comparing ? cancel() : dispatch({ type: "compare" }))}
        handoff={handoff}
        make={make}
        close={close}
      />
      <div
        {...stage.props}
        data-drag={stage.drag}
        className={cn(
          "@container/stage relative isolate min-h-0 flex-1 overflow-hidden [&:has([data-drag=over])>[data-slot=dropzone-overlay]]:hidden",
          previewing ? "bg-card" : "bg-muted/20",
        )}
      >
        <CanvasPane
          itemId={item.id}
          board={board}
          marking={mark}
          hint={Option.isSome(hint)}
          context={{
            canvasItems: canvas.items,
            selected: selectedItems,
            cutSelected,
            layoutLocked: moves.layoutLocked,
            cutAt: (client) =>
              cutAt(view, shown ?? noCuts, cutLocked, canvasFigures.cutLocked, client),
            commitCanvas,
            updateShot,
            select,
            notify: (message) => toast(message, { id: message }),
          }}
          all={all}
          plan={plan ?? noCuts}
          pan={pan}
          panButtons={panButtons}
          locked={locked}
          editing={editing}
          comparing={comparing}
          previewing={previewing}
          change={change}
          refresh={refresh}
        />
        {previewing ? (
          <div className="absolute inset-x-0 top-0 bottom-14 @max-2xl/stage:bottom-24">
            <ShowCutFigures value>
              <StoryPlayer beats={beats} blocked={blocked} choose={choose}>
                {prompt}
              </StoryPlayer>
            </ShowCutFigures>
          </div>
        ) : (
          prompt
        )}
        <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-col items-center gap-2 text-sm">
          {!prompt && (
            <PendingPointers className="pointer-events-auto max-w-full rounded-2xl bg-popover px-2 py-1.5 shadow" />
          )}
          {page.kind === "board" && page.pending && edit && (
            <output className="pointer-events-auto flex items-center gap-2 rounded-full bg-popover px-3 py-2 whitespace-nowrap shadow">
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
          {state.matches({ ready: "lost" }) && (
            <p
              role="alert"
              className="pointer-events-auto rounded-2xl bg-popover px-3 py-2 text-center break-keep shadow select-text"
            >
              {c.lost}
            </p>
          )}
          {page.kind === "board" && edit && !updated && !page.pending && (
            <div className="pointer-events-auto flex items-center gap-2 rounded-2xl bg-popover px-3 py-2 shadow">
              <span className="select-text">
                {page.queued ? t.queued : page.question ? c.answer : t.failed}
              </span>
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
                    (jumpSelect ?? dispatch)({
                      type: "select",
                      target: {
                        selected: edit.selected,
                        ...(edit.shotIds && { shotIds: edit.shotIds }),
                        ...(edit.figures && { figures: edit.figures }),
                        ...(edit.styleFrames && !edit.figures && { styleFrames: true }),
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
        </div>
        {Option.isSome(hint) && (
          <p
            className={cn(
              "absolute z-10 text-center text-xs break-keep",
              previewing
                ? "right-64 bottom-5 left-4 @max-2xl/stage:right-4 @max-2xl/stage:bottom-14"
                : "inset-x-3 bottom-16 mx-auto w-fit max-w-full rounded-2xl bg-popover/90 px-3 py-1.5",
              valid ? "pointer-events-none text-muted-foreground" : "text-destructive select-text",
            )}
          >
            {t[hint.value]}
          </p>
        )}
        <CanvasTools
          add={add}
          bounds={bounds}
          beats={beats}
          valid={valid}
          blocked={blocked}
          locked={locked}
          layoutLocked={moves.layoutLocked}
          pan={pan}
          onSpacePan={setSpacePan}
          styleFrames={styleFrames}
          openLocal={openLocal}
        />
        <DropOutline drag={stage.drag} label={labels.attach} />
      </div>
      {page.kind === "board" && shown !== undefined && (
        <StoryScript
          beats={beats}
          why={shown.why}
          choose={(number) =>
            (jumpSelect ?? dispatch)({
              type: "select",
              target: selectionTarget(
                plan ?? noCuts,
                { target: { selected: [number] }, items: [] },
                canvas,
              ),
              items: [],
            })
          }
        />
      )}
      <CanvasPalette open={palette} onOpenChange={setPalette} />
    </section>
  );
}
