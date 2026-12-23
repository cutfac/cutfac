import { useNodeId } from "@xyflow/react";
import type { KeyboardEvent, MouseEvent } from "react";

import { cn } from "@/lib/utils";

import { rowsOf } from "../../../../src/core/planningCanvas.ts";
import { useMessages } from "../../i18n/index.ts";
import { cutTimeLabels, shotPlaces, usePlanFilm } from "../../lib/plan-time.ts";
import { playingCutRing } from "../../lib/playing-cut.ts";
import { shotHeadline } from "../../lib/shot-text.ts";
import type { Concept, Shot } from "../../lib/storyboard.ts";
import { rowNodeId } from "./canvas-nodes.ts";
import { cutRatio } from "./figures/figure-targets.ts";
import { lockedSourceRow } from "./figures/source-row.ts";
import { LineOverrun } from "./line-overrun.tsx";
import { usePlanning } from "./planning-context.ts";
import { ShowCutFigures, StoryDrawing } from "./story-shot.tsx";

export function ReadOnlyCut({
  shot,
  number,
  start,
  end,
  plan,
  className,
  playing = false,
  lowZoom = false,
  selected = false,
  toggleCut,
  openRow,
}: {
  shot: Shot;
  number?: number;
  start?: number;
  end?: number;
  plan?: Concept | undefined;
  className?: string;
  playing?: boolean;
  lowZoom?: boolean;
  selected?: boolean | undefined;
  toggleCut?: ((number: number) => void) | undefined;
  openRow?: (() => void) | undefined;
}) {
  const s = useMessages().story;
  const planning = usePlanning();
  const film = usePlanFilm(planning?.item, plan);
  const nodeId = useNodeId();

  const row =
    planning === undefined || nodeId === null
      ? undefined
      : rowsOf(planning.canvas).find((entry) => rowNodeId(entry.id) === nodeId);

  const locked = lockedSourceRow(planning?.page, row?.version);

  const time =
    start === undefined || end === undefined
      ? undefined
      : cutTimeLabels(shotPlaces(film, shot), start, end, s);

  const heading = shotHeadline(shot);
  const hasLine = shot.line.trim() !== "";
  const picture = shot.still ?? shot.frame;
  const portrait = picture !== undefined && picture.width < picture.height;
  const ratio = cutRatio(shot);

  return (
    <article
      data-cross-selected={selected || undefined}
      {...(toggleCut &&
        number !== undefined && {
          role: "button",
          tabIndex: 0,
          "aria-pressed": selected,
          onClick: (event: MouseEvent) => {
            if (!event.shiftKey) return;
            event.stopPropagation();
            toggleCut(number);
          },
          onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
            if (event.repeat || (event.key !== "Enter" && event.key !== " ")) return;
            event.preventDefault();
            event.stopPropagation();

            if (event.shiftKey) toggleCut(number);
            else openRow?.();
          },
        })}
      data-playing-cut={playing ? "" : undefined}
      className={cn(
        "flex size-full min-h-0 flex-col overflow-hidden rounded-3xl border bg-card p-3 text-card-foreground shadow-sm transition-colors",
        playing && playingCutRing(lowZoom),
        toggleCut && "focus-visible:ring-2 focus-visible:ring-selection",
        selected && "border-brand ring-2 ring-brand/40",
        className,
      )}
    >
      {number !== undefined && (
        <header className="mb-2 flex items-center gap-2 text-xs tabular-nums">
          <span className="shrink-0 rounded-lg bg-muted px-2 py-1 font-semibold">
            {String(number).padStart(2, "0")}
          </span>
          {time !== undefined && (
            <span className="min-w-0 truncate text-muted-foreground" title={time.title}>
              {time.label}
            </span>
          )}
          <LineOverrun shot={shot} />
        </header>
      )}
      <div className={cn("flex min-h-0 flex-1 gap-2", !portrait && "flex-col")}>
        <div
          className={cn(
            "@container-size flex shrink-0 items-center justify-center",
            portrait ? "h-full w-1/2" : "h-32 w-full",
          )}
        >
          <div
            data-cut-picture={locked ? "" : undefined}
            style={{ "--ratio": ratio }}
            className="relative flex aspect-(--ratio) w-[min(100cqw,100cqh*var(--ratio))] shrink-0 items-center justify-evenly overflow-hidden rounded-2xl bg-muted text-5xl leading-none"
          >
            <ShowCutFigures value>
              <StoryDrawing shot={shot} />
            </ShowCutFigures>
          </div>
        </div>
        <div
          className={cn(
            "grid min-h-0 min-w-0 content-start gap-1 wrap-anywhere break-keep",
            portrait && "self-center",
          )}
        >
          <p className="line-clamp-2 text-base leading-5 font-semibold" title={heading}>
            {heading}
          </p>
          {hasLine && (
            <p className="line-clamp-2 text-sm text-muted-foreground" title={shot.line}>
              {shot.line.trim()}
            </p>
          )}
          {heading !== shot.visual && (
            <p
              className={cn(
                "text-sm text-muted-foreground",
                hasLine ? "line-clamp-2" : "line-clamp-3",
              )}
              title={shot.visual}
            >
              {shot.visual}
            </p>
          )}
        </div>
      </div>
    </article>
  );
}
