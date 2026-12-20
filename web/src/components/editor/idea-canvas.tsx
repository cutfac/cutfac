import "@xyflow/react/dist/base.css";
import {
  Background,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewportStore,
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
import { useState } from "react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { cn, safeHttpUrl } from "@/lib/utils";

import { useMessages } from "../../i18n/index.ts";
import type { Pitch } from "../../lib/creative.ts";
import { CanvasExit, useCanvasWindow } from "./canvas-window.tsx";
import type { CreativePage } from "./creative-page.ts";
import { AreaMark } from "./stage-marks.tsx";
import { useStoryControls, useStorySelection } from "./story-selection.ts";

type IdeaNode = Node<
  { idea: Pitch; number: number; chosen: boolean; recommended: boolean; toggle: () => void },
  "pitch"
>;

function Details({ idea, chosen, toggle }: IdeaNode["data"]) {
  const { creative: c } = useMessages();
  const { document } = useCanvasWindow();
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button
            variant="quiet"
            size="xs"
            className="ml-auto"
            aria-label={c.details + " · " + idea.title}
          />
        }
      >
        {c.details}
        <ArrowUpRightIcon />
      </DialogTrigger>
      {open && (
        <DialogContent
          container={document.body}
          className="max-h-[86dvh] grid-rows-[auto_minmax(0,1fr)_auto]"
        >
          <DialogTitle className="mr-5 wrap-anywhere">{idea.title}</DialogTitle>
          <SelectionArea className="grid gap-4 overflow-y-auto text-sm leading-relaxed wrap-anywhere break-keep">
            <p className="font-medium">{idea.hook}</p>
            <p>{idea.premise}</p>
            <div>
              <h4 className="font-semibold">{c.explain}</h4>
              {idea.why}
            </div>
            {idea.basis && (
              <div>
                <h4 className="font-semibold">{c.basis}</h4>
                {idea.basis}
              </div>
            )}
            {idea.approach && (
              <div>
                <h4 className="font-semibold">{c.approach}</h4>
                {idea.approach}
              </div>
            )}
            {idea.sources?.map(({ label, url }, i) => {
              const safe = safeHttpUrl(url);

              if (Option.isNone(safe)) return null;

              return (
                <a
                  key={i}
                  className="inline-flex items-center gap-1 underline underline-offset-2"
                  href={safe.value}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {label}
                  <ArrowUpRightIcon className="size-3" />
                </a>
              );
            })}
          </SelectionArea>
          <Button
            className="justify-self-end"
            onClick={() => {
              toggle();
              setOpen(false);
            }}
          >
            {chosen ? c.unpick : c.pick}
          </Button>
        </DialogContent>
      )}
    </Dialog>
  );
}

function Card({ data }: NodeProps<IdeaNode>) {
  const { idea, chosen, number, toggle, recommended } = data;
  const { creative: c, composer } = useMessages();
  const compact = useViewportStore((s) => s.transform[2] < 0.85);

  return (
    <article
      data-story-shot={number}
      className={cn(
        "pointer-events-auto flex size-full flex-col gap-2.5 rounded-3xl border bg-card p-5 text-base leading-5 wrap-anywhere break-keep text-card-foreground shadow-sm transition-colors",
        chosen ? "border-brand ring-2 ring-brand/35" : "hover:border-foreground/50",
      )}
    >
      <div className="flex items-center gap-1">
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
          {recommended && (
            <span className="rounded-lg bg-brand/15 px-1.5 py-0.5 text-xs">{c.recommended}</span>
          )}
          <span className="text-xs font-normal text-muted-foreground">
            {composer.seconds(idea.seconds)}
          </span>
        </button>
        <Details {...data} />
      </div>
      <div className="flex items-start gap-2">
        <h3 className="line-clamp-2 flex-1 text-xl leading-6 font-semibold">{idea.title}</h3>
        <span aria-hidden className="max-w-20 truncate text-xl leading-6">
          {idea.sketch || <LightbulbIcon />}
        </span>
      </div>
      <p className="line-clamp-2 shrink-0 font-medium">{idea.hook}</p>
      <p
        className={cn(
          "text-muted-foreground",
          !compact && "text-sm leading-5",
          idea.approach ? "line-clamp-4" : "line-clamp-6",
        )}
      >
        {idea.premise}
      </p>
      <div
        className={cn("mt-auto grid shrink-0 gap-2 border-t pt-3", !compact && "text-sm leading-5")}
      >
        <div>
          <p className="mb-1 text-xs font-medium text-muted-foreground">{c.explain}</p>
          <p className={idea.approach ? "line-clamp-3" : "line-clamp-5"}>{idea.why}</p>
        </div>
        {idea.approach && (
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">{c.approach}</p>
            <p className="line-clamp-3">{idea.approach}</p>
          </div>
        )}
      </div>
    </article>
  );
}

const types = { pitch: Card };

const fit = { padding: 18, maxZoom: 1.1 };

const proOptions = { hideAttribution: true };

interface Props {
  ideas: readonly Pitch[];
  recommendation: Extract<CreativePage, { kind: "ideas" }>["recommendation"];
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

function Canvas({
  ideas,
  recommendation,
  selected,
  choose,
  disabled,
  more,
  develop,
  board,
  make,
  close,
}: Props) {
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
    width: 336,
    height: 424,
    position: { x: (i % 3) * 356, y: Math.floor(i / 3) * 444 },
    data: {
      idea,
      number: i + 1,
      chosen: selected.includes(idea),
      recommended: recommendation?.number === i + 1,
      toggle: () => toggle(i),
    },
  }));

  return (
    <section aria-label={t.ideas} className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex min-w-36 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-sm break-keep">
          {recommendation ? (
            <>
              <span className="font-semibold">{t.recommendation(recommendation.number)}</span>
              <span className="min-w-48 flex-1 text-pretty text-muted-foreground">
                {recommendation.reason}
              </span>
            </>
          ) : (
            t.ideas
          )}
        </h2>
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
            proOptions={proOptions}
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
