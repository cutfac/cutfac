import { useViewportStore, type Node, type NodeProps } from "@xyflow/react";
import {
  ArrowRightIcon,
  CheckIcon,
  ExpandIcon,
  GripVerticalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { use } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import { fileUrl } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import type { Box } from "../../lib/box.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { cutTimeLabels, shotPlaces, usePlanFilm } from "../../lib/plan-time.ts";
import { shotHeadline } from "../../lib/shot-text.ts";
import type { Shot } from "../../lib/storyboard.ts";
import { CUT_HEIGHT, CUT_WIDTH } from "./canvas-board.ts";
import { usePlanning } from "./planning-context.ts";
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
    only: boolean;
    region: Box | undefined;
    choose: () => void;
    edit: () => void;
    inspect: () => void;
    forget: () => void;
    update: (patch: Partial<Shot>) => void;
    insert: () => void;
    remove: () => void;
  },
  "shot"
>;

function useItemDir() {
  const fromView = use(ItemDir);
  const fromSession = useEditorSession().item?.dir;

  return fromView ?? fromSession;
}

export function StoryDrawing({ shot }: { shot: Shot }) {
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
  const t = useMessages().story;
  const canvas = useMessages().canvas;
  const { page, item } = usePlanning()!;
  const { state } = useStoryInteraction();
  const compact = useViewportStore((s) => s.transform[2] < 0.65);
  const small = useViewportStore((s) => s.transform[2] < 0.43);
  const tiny = useViewportStore((s) => s.transform[2] < 0.28);
  const { number, shot, start, end, active, editing, locked, canDrag } = data;
  const comparing = state.matches({ ready: "comparing" });

  const shown =
    page.kind === "board" ? (comparing && page.edit ? page.edit.plan : page.plan) : undefined;

  const film = usePlanFilm(item, shown);
  const time = cutTimeLabels(shotPlaces(film, shot), start, end, t);
  const heading = shotHeadline(shot);
  const hasLine = shot.line.trim() !== "";
  const picture = shot.still ?? shot.frame;
  const portrait = picture !== undefined && picture.width < picture.height;
  const ratio = picture === undefined ? 15 / 8 : picture.width / picture.height;

  return (
    <article
      data-story-shot={number}
      aria-label={t.selection(String(number))}
      className={cn(
        "pointer-events-auto relative flex size-full flex-col rounded-3xl border bg-card p-3 text-card-foreground shadow-sm transition-colors",
        active || editing ? "border-brand ring-2 ring-brand/40" : "hover:border-foreground/40",
      )}
    >
      <header className="mb-2 flex items-center gap-2 text-xs tabular-nums">
        <span
          data-canvas-grip
          title={canDrag ? canvas.drag : undefined}
          className={cn(
            "shrink-0",
            canDrag
              ? "cursor-grab text-muted-foreground active:cursor-grabbing"
              : "cursor-default text-muted-foreground/35",
          )}
        >
          <GripVerticalIcon className="size-4" />
        </span>
        <span
          className={cn(
            "shrink-0 rounded-lg px-2 py-1 font-semibold",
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
            "mr-auto min-w-0 truncate text-muted-foreground",
            compact && "text-xl",
            small && "text-3xl",
            tiny && "hidden",
          )}
          title={time.title}
        >
          {small ? `${shot.seconds}${t.seconds}` : time.label}
        </span>
        {data.changed && (
          <CheckIcon className="size-4 text-selection" aria-label={t.updated(String(number))} />
        )}
        {!editing && !tiny && (
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={locked}
            aria-label={t.expand(number)}
            title={t.expand(number)}
            onClick={data.inspect}
          >
            <ExpandIcon />
          </Button>
        )}
        {editing ? (
          <Button variant="secondary" size="xs" onClick={data.edit}>
            {t.done}
          </Button>
        ) : (
          <Button
            size="icon-xs"
            variant="ghost"
            className={small ? "sr-only focus:not-sr-only" : undefined}
            aria-label={t.edit}
            title={t.edit}
            onClick={data.edit}
            disabled={locked}
          >
            <PencilIcon />
          </Button>
        )}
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
              onClick={data.remove}
            >
              <Trash2Icon />
            </Button>
          </div>
          {shot.frame && (
            <Button variant="outline" size="xs" onClick={data.forget}>
              {t.colorOriginal}
            </Button>
          )}
          {(["line", "visual", "purpose"] as const).map((field) => (
            <label key={field}>
              {t[field]}
              <Textarea
                className="min-h-9"
                rows={1}
                value={shot[field]}
                onChange={(e) => data.update({ [field]: e.target.value })}
              />
            </label>
          ))}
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
            <button
              style={{ "--ratio": ratio }}
              type="button"
              data-story-frame
              aria-label={t.pick(number)}
              aria-pressed={active}
              onClick={(event) => {
                if (event.detail === 0) data.choose();
              }}
              title={small ? [shot.line, shot.visual].filter(Boolean).join("\n") : shot.purpose}
              className={cn(
                "relative flex aspect-(--ratio) w-[min(100cqw,100cqh*var(--ratio))] shrink-0 items-center justify-evenly overflow-hidden rounded-2xl bg-muted leading-none outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-selection",
                compact ? "text-6xl" : "text-5xl",
                tiny && "text-8xl",
              )}
            >
              <StoryDrawing shot={shot} />
              {data.region && <AreaMark box={data.region} look="set" />}
            </button>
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
          className="pointer-events-none absolute top-1/2 -right-7 size-5 -translate-y-1/2 text-muted-foreground/65"
        />
      )}
    </article>
  );
}

export const shotTypes = { shot: ShotCard };
