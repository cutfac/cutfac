import { useViewportStore, type Node, type NodeProps } from "@xyflow/react";
import {
  ArrowRightIcon,
  ExpandIcon,
  GripVerticalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { createContext, use, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

import { fileUrl } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import type { Box } from "../../lib/box.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { cutTimeLabels, shotPlaces, usePlanFilm } from "../../lib/plan-time.ts";
import { playingCutOutline, playingCutRing } from "../../lib/playing-cut.ts";
import { shotHeadline } from "../../lib/shot-text.ts";
import type { Concept, Shot } from "../../lib/storyboard.ts";
import { CUT_HEIGHT, CUT_WIDTH } from "./canvas-board.ts";
import { CutFigurePins } from "./canvas-figure-pins.tsx";
import { shownPlan } from "./creative-page.ts";
import { CutFigureLayer } from "./figures/cut-figure-layer.tsx";
import { CutFiguresView } from "./figures/cut-figures-view.tsx";
import type { CanvasCommit } from "./figures/figure-contract.ts";
import { cutRatio } from "./figures/figure-targets.ts";
import { LineOverrun } from "./line-overrun.tsx";
import { usePlanning } from "./planning-context.ts";
import { ShotFields } from "./shot-fields.tsx";
import { Sketch, validDrawing } from "./sketch.tsx";
import { AreaMark } from "./stage-marks.tsx";
import { useStoryInteraction } from "./story-interaction.tsx";
import { ItemDir, StyleArtwork } from "./style-artwork.tsx";

const symbols = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export const WIDTH = CUT_WIDTH;

export const HEIGHT = CUT_HEIGHT;

export type ShotNode = Node<
  {
    number: number;
    shot: Shot;
    start: number;
    end: number;
    next: boolean;
    active: boolean;
    changed: boolean;
    editing: boolean;
    locked: boolean;
    canDrag: boolean;
    toggleCut?: (() => void) | undefined;
    only: boolean;
    playing?: boolean;
    region: Box | undefined;
    selectedFigures: readonly string[] | undefined;
    choose: () => void;
    edit: () => void;
    inspect: () => void;
    forget: () => void;
    update: (patch: Partial<Shot>) => void;
    insert: () => void;
    remove: (commit: CanvasCommit, current: () => Concept | undefined) => Promise<void>;
  },
  "shot"
>;

function useItemDir() {
  const fromView = use(ItemDir);
  const fromSession = useEditorSession().item?.dir;

  return fromView ?? fromSession;
}

export const ShowCutFigures = createContext(false);

export function StoryDrawing({ shot }: { shot: Shot }) {
  const showFigures = use(ShowCutFigures);

  return (
    <>
      <ShotPicture shot={shot} />
      {showFigures && !!shot.figures?.length && (
        <CutFiguresView figures={shot.figures} ratio={cutRatio(shot)} />
      )}
    </>
  );
}

function ShotPicture({ shot }: { shot: Shot }) {
  const dir = useItemDir();

  if (shot.still && dir !== undefined)
    return (
      <img
        src={fileUrl(`${dir}/${shot.still.src}`)}
        alt={shot.visual}
        draggable={false}
        className="size-full object-cover"
      />
    );

  if (shot.frame) return <StyleArtwork frame={shot.frame} title={shot.visual} />;

  return (
    <>
      {validDrawing(shot.drawing) ? (
        <Sketch path={shot.drawing} title={shot.visual} className="size-full" />
      ) : (
        Array.from(symbols.segment(shot.sketch))
          .filter((x) => x.segment.trim())
          .slice(0, 3)
          .map(({ index, segment }) => (
            <span data-subject key={index} aria-hidden>
              {segment}
            </span>
          ))
      )}
    </>
  );
}

function ShotCard({ data }: NodeProps<ShotNode>) {
  const { story: t } = useMessages();
  const canvas = useMessages().canvas;
  const { page, item, commitCanvas, cutEditing } = usePlanning()!;
  const session = useEditorSession();
  const { state } = useStoryInteraction();
  const compact = useViewportStore((s) => s.transform[2] < 0.65);
  const small = useViewportStore((s) => s.transform[2] < 0.43);
  const tiny = useViewportStore((s) => s.transform[2] < 0.28);
  const { number, shot, start, end, active, editing, locked, canDrag } = data;
  const playing = data.playing === true;
  const frame = useRef<HTMLButtonElement>(null);

  const chrome =
    !active &&
    !editing &&
    "pointer-events-none opacity-0 group-hover/shot:pointer-events-auto group-hover/shot:opacity-100 group-focus-within/shot:pointer-events-auto group-focus-within/shot:opacity-100";

  const shown = shownPlan(page, state.matches({ ready: "comparing" }));
  const film = usePlanFilm(item, shown);
  const time = cutTimeLabels(shotPlaces(film, shot), start, end, t);
  const heading = shotHeadline(shot);
  const hasLine = shot.line.trim() !== "";
  const picture = shot.still ?? shot.frame;
  const portrait = picture !== undefined && picture.width < picture.height;
  const ratio = cutRatio(shot);

  return (
    <article
      data-story-shot={number}
      data-playing-cut={playing ? "" : undefined}
      aria-label={t.selection(String(number))}
      onPointerDown={(event) => {
        // Keep double-clicks on the frame while selection still receives move/up by bubbling.
        if (event.defaultPrevented && !editing && !locked && event.button === 0 && event.isPrimary)
          frame.current?.setPointerCapture(event.pointerId);
      }}
      className={cn(
        "group/shot pointer-events-auto relative flex size-full flex-col rounded-3xl border bg-card p-3 text-card-foreground shadow-sm transition-colors",
        active || editing ? "border-brand ring-2 ring-brand/40" : "hover:border-foreground/40",
        playing && !active && !editing && playingCutRing(compact),
        playing && (active || editing) && playingCutOutline(compact),
      )}
    >
      <header
        className={cn(
          "mb-2 flex items-center text-xs tabular-nums",
          compact && !small ? "flex-wrap gap-x-1 gap-y-1" : "gap-1",
        )}
      >
        <span
          data-canvas-grip
          title={canDrag ? canvas.drag : undefined}
          className={cn(
            "-m-1 shrink-0 p-1",
            chrome,
            canDrag
              ? "cursor-grab text-muted-foreground active:cursor-grabbing"
              : "cursor-default text-muted-foreground/35",
          )}
        >
          <GripVerticalIcon className="size-4" />
        </span>
        <span
          className={cn(
            "shrink-0 rounded-lg px-1.5 py-1 font-semibold",
            compact && "text-2xl",
            small && "text-4xl",
            tiny && "text-6xl",
            active || editing ? "bg-brand text-brand-foreground" : "bg-muted",
          )}
        >
          {String(number).padStart(2, "0")}
        </span>
        <span
          className={cn(
            "flex min-w-0 items-center gap-1 text-muted-foreground",
            compact && !small ? "order-last basis-full text-xl" : small && "text-3xl",
            tiny && "hidden",
          )}
        >
          <span className="truncate" title={time.title}>
            {small ? `${shot.seconds}${t.seconds}` : compact ? time.compact : time.label}
          </span>
          <LineOverrun shot={shot} />
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {data.changed && (
            <span
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a CSS dot has no image source
              role="img"
              aria-label={canvas.changedCut}
              title={canvas.changedCut}
              className="flex size-3 shrink-0 items-center justify-center"
            >
              <span className="size-2 rounded-full bg-muted-foreground" aria-hidden />
            </span>
          )}
          {!editing && (
            <div className={cn("flex items-center gap-1", chrome)}>
              <Button
                size="icon-xs"
                variant="ghost"
                className="-mx-0.5 size-6"
                disabled={locked}
                aria-label={t.expand(number)}
                title={t.expand(number)}
                onClick={data.inspect}
              >
                <ExpandIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                className="-mx-0.5 size-6"
                aria-label={t.edit}
                title={t.edit}
                onClick={data.edit}
                disabled={locked}
              >
                <PencilIcon />
              </Button>
            </div>
          )}
          {editing && (
            <Button variant="secondary" size="xs" onClick={data.edit}>
              {t.done}
            </Button>
          )}
        </div>
      </header>
      {editing ? (
        <div data-direct className="grid min-h-0 gap-2 overflow-y-auto text-xs">
          <div className="flex items-end gap-1">
            <label className="flex-1">
              {t.sketch}
              <Input
                value={shot.sketch}
                onChange={(e) => data.update({ sketch: e.target.value, drawing: "" })}
              />
            </label>
            <label className="w-20">
              {t.seconds}
              <Input
                type="number"
                min={0.01}
                max={3600}
                step="any"
                value={shot.seconds || ""}
                onChange={(e) => data.update({ seconds: Number(e.target.value) })}
              />
            </label>
            <Button
              size="icon-sm"
              variant="ghost"
              title={t.insert}
              aria-label={t.add}
              onClick={data.insert}
            >
              <PlusIcon />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              title={t.remove}
              aria-label={t.remove}
              disabled={data.only}
              onClick={() =>
                void data.remove(commitCanvas, () => session.get("storyDrafts").get(page.key))
              }
            >
              <Trash2Icon />
            </Button>
          </div>
          {shot.frame && (
            <Button variant="outline" size="xs" onClick={data.forget}>
              {t.colorOriginal}
            </Button>
          )}
          <ShotFields shot={shot} update={data.update} story={t} />
        </div>
      ) : (
        <div className={cn("flex min-h-0 flex-1 gap-2 overflow-hidden", !portrait && "flex-col")}>
          <div
            className={cn(
              "@container-size flex shrink-0 items-center justify-center",
              portrait ? "h-full w-1/2" : "h-32 w-full",
              tiny && "size-full",
            )}
          >
            <div
              style={{ "--ratio": ratio }}
              className="relative aspect-(--ratio) w-[min(100cqw,100cqh*var(--ratio))] shrink-0"
            >
              <button
                ref={frame}
                type="button"
                data-story-frame
                aria-label={t.pick(number)}
                aria-pressed={active}
                onDoubleClick={() => {
                  if (!locked) data.inspect();
                }}
                onKeyDown={(event) => {
                  if (event.repeat || event.nativeEvent.isComposing) return;

                  if (event.key !== "Enter" && event.key !== " ") return;

                  if (event.shiftKey) {
                    if (data.toggleCut === undefined) return;
                    event.preventDefault();
                    event.stopPropagation();
                    data.toggleCut();

                    return;
                  }

                  if (event.key !== "Enter") return;
                  event.preventDefault();

                  if (!locked) data.edit();
                }}
                onClick={(event) => {
                  if (event.detail === 0 && !event.shiftKey) data.choose();
                }}
                title={small ? [shot.line, shot.visual].filter(Boolean).join("\n") : shot.purpose}
                className={cn(
                  "relative flex size-full items-center justify-evenly overflow-hidden rounded-2xl bg-muted leading-none outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-selection",
                  compact ? "text-6xl" : "text-5xl",
                  tiny && "text-8xl",
                )}
              >
                <ShotPicture shot={shot} />
                {data.region && <AreaMark box={data.region} look="set" />}
              </button>
              <CutFigureLayer
                shotId={shot.id ?? ""}
                number={number}
                figures={shot.figures ?? []}
                ratio={ratio}
                editable={cutEditing && canDrag && !!shot.id}
                selected={data.selectedFigures ?? []}
              />
              <CutFigurePins
                shot={shot}
                number={number}
                ratio={ratio}
                selectedFigures={data.selectedFigures}
              />
            </div>
          </div>
          <div
            className={cn(
              "grid min-h-0 min-w-0 content-start gap-1 wrap-anywhere break-keep",
              portrait && "self-center",
              tiny && "sr-only",
            )}
          >
            <p
              className={cn(
                "line-clamp-2 font-semibold",
                compact ? "text-2xl" : "text-base leading-5",
                small && "text-3xl leading-tight",
              )}
              title={heading}
            >
              {heading}
            </p>
            {!compact && hasLine && (
              <p className="line-clamp-2 text-sm text-muted-foreground" title={shot.line}>
                {shot.line.trim()}
              </p>
            )}
            {!compact && heading !== shot.visual && (
              <p
                className={cn(
                  "text-sm text-muted-foreground",
                  hasLine
                    ? portrait
                      ? "line-clamp-4"
                      : "line-clamp-2"
                    : portrait
                      ? "line-clamp-7"
                      : "line-clamp-4",
                )}
                title={shot.visual}
              >
                {shot.visual}
              </p>
            )}
          </div>
        </div>
      )}
      {data.next && (
        <ArrowRightIcon
          aria-hidden
          className="pointer-events-none absolute top-1/2 -right-7 size-5 -translate-y-1/2 text-muted-foreground/35"
        />
      )}
    </article>
  );
}

export const shotTypes = { shot: ShotCard };
