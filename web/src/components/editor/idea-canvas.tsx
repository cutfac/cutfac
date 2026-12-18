import "@xyflow/react/dist/base.css";
import {
  Background,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { Option } from "effect";
import {
  ArrowUpRightIcon,
  CheckIcon,
  HandIcon,
  LightbulbIcon,
  MaximizeIcon,
  MinusIcon,
  MousePointer2Icon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn, safeHttpUrl } from "@/lib/utils";

import { useMessages } from "../../i18n/index.ts";
import type { Pitch } from "../../lib/creative.ts";
import { CanvasExit } from "./canvas-window.tsx";
import { AreaMark } from "./stage-marks.tsx";
import { useStoryControls, useStorySelection } from "./story-selection.ts";

type IdeaNode = Node<{ idea: Pitch; number: number; chosen: boolean; toggle: () => void }, "pitch">;

function Card({ data }: NodeProps<IdeaNode>) {
  const { idea, chosen, number, toggle } = data;
  const { creative: c, composer } = useMessages();

  return (
    <article
      data-story-shot={number}
      className={cn(
        "pointer-events-auto flex size-full flex-col gap-3 rounded-3xl border bg-card p-5 text-card-foreground shadow-sm transition-colors",
        chosen ? "border-brand ring-2 ring-brand/35" : "hover:border-foreground/50",
      )}
    >
      <button
        type="button"
        data-story-frame
        aria-label={idea.title}
        aria-pressed={chosen}
        onClick={(event) => {
          if (event.detail === 0) toggle();
        }}
        className="flex items-center gap-2 rounded-xl text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-selection"
      >
        <span
          className={cn(
            "flex size-7 items-center justify-center rounded-full border tabular-nums",
            chosen ? "border-brand bg-brand text-brand-foreground" : "text-muted-foreground",
          )}
        >
          {chosen ? <CheckIcon className="size-4" /> : number}
        </span>
        <span className="ml-auto text-xs font-normal text-muted-foreground">
          {composer.seconds(idea.seconds)}
        </span>
      </button>
      <div
        className="flex h-24 shrink-0 items-center justify-center rounded-2xl bg-muted text-5xl"
        aria-hidden
      >
        {idea.sketch || <LightbulbIcon />}
      </div>
      <div className="grid content-start gap-2 overflow-y-auto text-base leading-relaxed wrap-anywhere break-keep">
        <h3 className="text-xl font-semibold">{idea.title}</h3>
        <p className="font-medium">{idea.hook}</p>
        <p className="text-muted-foreground">{idea.premise}</p>
        <div className="mt-1 border-t pt-3 text-sm">
          <p className="mb-1 font-medium">{c.explain}</p>
          {idea.why}
        </div>
        {idea.sources?.map(({ label, url }, i) => {
          const safe = safeHttpUrl(url);

          if (Option.isNone(safe)) return null;

          return (
            <a
              key={i}
              className="inline-flex items-center gap-1 text-sm underline underline-offset-2"
              href={safe.value}
              target="_blank"
              rel="noopener noreferrer"
            >
              {label}
              <ArrowUpRightIcon className="size-3" />
            </a>
          );
        })}
      </div>
    </article>
  );
}

const types = { pitch: Card };

const fit = { padding: 18, maxZoom: 1.1 };

interface Props {
  ideas: readonly Pitch[];
  selected: readonly Pitch[];
  choose: (indices: number[]) => void;
  disabled: boolean;
  more: () => void;
  develop: () => void;
  board: () => void;
  make: () => void;
  close: () => void;
}

export default function IdeaCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

function Canvas({ ideas, selected, choose, disabled, more, develop, board, make, close }: Props) {
  const { creative: t, story } = useMessages();
  const flow = useReactFlow<IdeaNode>();
  const { state, dispatch, panButtons } = useStoryControls(fit);
  const pan = state.matches({ ready: "panning" });

  const indices = ideas.flatMap((idea, i) => (selected.includes(idea) ? [i] : []));

  const toggle = (i: number) =>
    choose(indices.includes(i) ? indices.filter((n) => n !== i) : [...indices, i]);

  const { events, outline } = useStorySelection(
    pan,
    undefined,
    (target) => {
      dispatch({ type: "cancel" });

      if (!target) choose([]);
      else if (target.selected.length === 1) toggle(target.selected[0] - 1);
      else choose(target.selected.map((n) => n - 1));
    },
    () => dispatch({ type: "mark" }),
    state.matches({ ready: "marking" }),
  );

  const nodes: IdeaNode[] = ideas.map((idea, i) => ({
    type: "pitch",
    id: String(i + 1),
    width: 280,
    height: 460,
    position: { x: (i % 3) * 304, y: Math.floor(i / 3) * 488 },
    data: { idea, number: i + 1, chosen: selected.includes(idea), toggle: () => toggle(i) },
  }));

  return (
    <section aria-label={t.ideas} className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-medium">{t.ideas}</h2>
        <Button size="sm" variant="outline" onClick={more} disabled={disabled}>
          <RefreshCwIcon />
          {t.more}
        </Button>
        <CanvasExit close={close} />
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-3xl border bg-muted/25">
        <div className="absolute inset-0 touch-none" {...events}>
          <ReactFlow<IdeaNode>
            nodes={nodes}
            nodeTypes={types}
            noWheelClassName="overflow-y-auto"
            nodesDraggable={false}
            nodesFocusable={false}
            nodesConnectable={false}
            elementsSelectable={false}
            deleteKeyCode={null}
            selectionKeyCode={null}
            panActivationKeyCode={null}
            panOnDrag={pan || panButtons}
            fitView
            fitViewOptions={fit}
            minZoom={0.2}
            maxZoom={2}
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
        <div className="absolute bottom-2 left-2 flex gap-1 rounded-2xl bg-popover p-1 shadow-sm">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={pan ? story.select : story.pan}
            title={pan ? story.select : story.pan}
            onClick={() => dispatch({ type: pan ? "cancel" : "pan" })}
          >
            {pan ? <MousePointer2Icon /> : <HandIcon />}
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={story.zoomOut}
            onClick={() => void flow.zoomOut()}
          >
            <MinusIcon />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={story.zoomIn}
            onClick={() => void flow.zoomIn()}
          >
            <PlusIcon />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={story.fit}
            onClick={() => void flow.fitView(fit)}
          >
            <MaximizeIcon />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <output className="mr-auto text-xs text-muted-foreground">
          {selected.length ? t.selection(selected.length) : t.choose}
        </output>
        {selected.length > 0 && (
          <>
            <Button size="sm" variant="ghost" disabled={disabled} onClick={make}>
              {t.make}
            </Button>
            <Button size="sm" variant="outline" disabled={disabled} onClick={board}>
              {t.toBoard}
            </Button>
            <Button size="sm" disabled={disabled} onClick={develop}>
              {selected.length > 1 ? t.mix : t.develop}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
