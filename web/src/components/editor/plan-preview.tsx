import { Fragment, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { planTitle } from "../../../../src/core/planning.ts";
import type { PlanValue } from "../../../../src/core/planningResult.ts";
import type { StoryboardEdit } from "../../../../src/core/storyboard.ts";
import { useMessages } from "../../i18n/index.ts";
import { planTimeLabels } from "../../lib/plan-time.ts";
import { shotHeadline } from "../../lib/shot-text.ts";
import { compareShots, timeline, type Beat, type Concept } from "../../lib/storyboard.ts";
import { CutFiguresView } from "./figures/cut-figures-view.tsx";
import { cutRatio } from "./figures/figure-targets.ts";
import { Sketch, validDrawing } from "./sketch.tsx";
import { StyleArtwork } from "./style-artwork.tsx";

const style = (changed: boolean) =>
  cn(
    "rounded-xl border p-3 text-sm wrap-anywhere break-keep",
    changed ? "border-brand/50 bg-brand/5" : "bg-muted/40",
  );

function ShotCard({
  beat,
  edited,
  action,
  region,
  figures = false,
}: {
  region?: StoryboardEdit["region"];
  beat: Beat | undefined;
  edited: boolean;
  action?: ReactNode;
  /** Draws the cut's figures over its picture, which then keeps the cut's shape as on the board. */
  figures?: boolean;
}) {
  const { story, creative: t } = useMessages();

  if (!beat)
    return (
      <div className="grid place-items-center rounded-xl border border-dashed p-3 text-center text-xs text-muted-foreground">
        {t.noShot}
      </div>
    );
  const { shot, start, end } = beat;
  const heading = shotHeadline(shot);
  const framed = figures && region === undefined;

  const picture = shot.frame ? (
    <StyleArtwork frame={shot.frame} title={shot.visual} region={region} />
  ) : validDrawing(shot.drawing) ? (
    <Sketch className="size-full" path={shot.drawing} title={shot.visual} />
  ) : (
    shot.sketch
  );

  return (
    <div className={style(edited)}>
      <div className="mb-1 flex justify-between gap-2 text-xs text-muted-foreground tabular-nums">
        <span className="shrink-0">{story.selection(String(beat.number))}</span>
        <span className="min-w-0 truncate" title={story.planTime}>
          {planTimeLabels(start, end, story).label}
        </span>
      </div>
      <div
        className={cn(
          "grid grid-rows-1 place-items-center overflow-hidden text-4xl",
          (shot.frame || framed) && "@container-size",
          shot.frame ? "my-2 h-56" : "h-24",
        )}
      >
        {framed ? (
          <div
            style={{ "--ratio": cutRatio(shot) }}
            className="relative grid aspect-(--ratio) w-[min(100cqw,100cqh*var(--ratio))] place-items-center overflow-hidden rounded-xl bg-muted"
          >
            {picture}
            {!!shot.figures?.length && (
              <CutFiguresView figures={shot.figures} ratio={cutRatio(shot)} />
            )}
          </div>
        ) : (
          picture
        )}
      </div>
      <p className="font-medium">{heading}</p>
      {shot.line.trim() !== "" && <p className="mt-1 text-muted-foreground">{shot.line.trim()}</p>}
      {heading !== shot.visual && <p className="mt-1 text-muted-foreground">{shot.visual}</p>}
      {action}
    </div>
  );
}

export function CompareBoards({
  left,
  right,
  edit,
}: {
  left: Concept;
  right: Concept;
  edit: StoryboardEdit | undefined;
}) {
  const { creative: t } = useMessages();
  const [all, setAll] = useState(false);
  const [focus, zoom] = useState(true);
  const rows = compareShots(left.shots, right.shots);
  const changed = rows.filter((row) => row.changed);
  const canFilter = changed.length > 0 && changed.length < rows.length;
  const shown = canFilter && !all ? changed : rows;
  const number = edit?.selected[0];

  const crop =
    number && edit?.styleFrames && left.shots[number - 1]?.frame && right.shots[number - 1]?.frame
      ? edit.region
      : undefined;

  return (
    <>
      <h3 className="font-medium wrap-anywhere">{left.title}</h3>
      <h3 className="font-medium wrap-anywhere">{right.title}</h3>
      {canFilter && (
        <div className="col-span-full flex items-center gap-1">
          <Button
            variant={all ? "quiet" : "secondary"}
            size="xs"
            aria-pressed={!all}
            onClick={() => setAll(false)}
          >
            {t.changesOnly} · {changed.length}
          </Button>
          <Button
            variant={all ? "secondary" : "quiet"}
            size="xs"
            aria-pressed={all}
            onClick={() => setAll(true)}
          >
            {t.allShots}
          </Button>
        </div>
      )}
      {crop && (
        <div className="col-span-full flex gap-1">
          <Button
            size="xs"
            variant={focus ? "secondary" : "quiet"}
            aria-pressed={focus}
            onClick={() => zoom(true)}
          >
            {t.closeUp}
          </Button>
          <Button
            size="xs"
            variant={!focus ? "secondary" : "quiet"}
            aria-pressed={!focus}
            onClick={() => zoom(false)}
          >
            {t.fullFrame}
          </Button>
        </div>
      )}
      {shown.map((row) => (
        <Fragment key={row.id}>
          <ShotCard
            beat={row.left}
            edited={row.changed}
            region={focus && row.left?.number === number ? crop : undefined}
            figures
          />
          <ShotCard
            beat={row.right}
            edited={row.changed}
            region={focus && row.right?.number === number ? crop : undefined}
            figures
          />
        </Fragment>
      ))}
    </>
  );
}

export function PlanPreview({
  value,
  previous,
  shotAction,
}: {
  value: PlanValue;
  shotAction?: (beat: Beat) => ReactNode;
  previous?: PlanValue | undefined;
}) {
  const { creative: t } = useMessages();

  return (
    <article
      className={cn("grid min-w-0 gap-2", !previous && value.kind === "board" && "sm:grid-cols-2")}
    >
      {value.kind !== "ideas" && (
        <h3 className="col-span-full text-base font-medium wrap-anywhere">{planTitle(value)}</h3>
      )}
      {value.kind === "board" &&
        timeline(value.plan.shots).map((beat) => (
          <ShotCard
            key={beat.shot.id ?? beat.number}
            beat={beat}
            edited={false}
            action={shotAction?.(beat)}
          />
        ))}
      {value.kind === "outline" &&
        (["hook", "cast", "story", "look", "sound", "script"] as const).map((field) => (
          <div
            key={field}
            className={style(
              previous?.kind === "outline" && value.outline[field] !== previous.outline[field],
            )}
          >
            <h4 className="mb-1 text-xs text-muted-foreground">{t[field]}</h4>
            <p className="whitespace-pre-wrap">{value.outline[field]}</p>
          </div>
        ))}
      {value.kind === "ideas" &&
        value.ideas.map((idea, i) => (
          <div key={i} className={style(false)}>
            <h4 className="font-semibold">{idea.title}</h4>
            <p>{idea.hook}</p>
            <p>{idea.premise}</p>
            <p className="mt-2">
              <span className="mr-2 font-medium">{t.explain}</span>
              {idea.why}
            </p>
            {idea.basis && (
              <p>
                <span className="mr-2 font-medium">{t.basis}</span>
                {idea.basis}
              </p>
            )}
            {idea.approach && (
              <p>
                <span className="mr-2 font-medium">{t.approach}</span>
                {idea.approach}
              </p>
            )}
            {value.recommendation?.number === i + 1 && (
              <p className="mt-1 font-medium">
                {t.recommended} · {value.recommendation.reason}
              </p>
            )}
          </div>
        ))}
    </article>
  );
}
