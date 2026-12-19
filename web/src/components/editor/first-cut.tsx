import { Option } from "effect";
import { CircleStopIcon, ClapperboardIcon, TextQuoteIcon } from "lucide-react";

import { SelectionArea } from "@/components/selection-area";
import { StackMark } from "@/components/stack-mark";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

import { SCENE_FILE } from "../../../../src/core/sceneSchema.ts";
import { fileUrl, type ItemDetail } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { draftStatus, draftStill, runStart, shotsOf } from "../../lib/first-cut.ts";
import { renderShare, spanTime } from "../../lib/render.ts";
import { askingOf, type LiveRun } from "../../lib/run.ts";
import { shotHeadline } from "../../lib/shot-text.ts";
import { useNow, type RenderView } from "./render-card.tsx";
import { RenderImage } from "./render-image.tsx";
import { SceneThumbnail } from "./scene-strip.tsx";
import { Sketch, validDrawing } from "./sketch.tsx";
import { StyleArtwork } from "./style-artwork.tsx";

interface FirstCutProps {
  item: ItemDetail;
  run: LiveRun;
  view: RenderView;
}

export function FirstCut({ item, run, view }: FirstCutProps) {
  const { render, shell } = view;
  const t = useMessages();
  const since = runStart(item, run);
  const rendering = render?.status === "running";
  const still = render?.preview ?? Option.getOrUndefined(draftStill(item, since));
  const status = draftStatus(run, render, Option.isSome(shell), t);

  const scene =
    rendering && render.scene?.batch === item.sequence?.batch ? render.scene : undefined;

  const shot = scene === undefined ? undefined : item.sequence?.scenes[scene.index - 1];
  const waiting = askingOf(run) !== undefined;
  const share = rendering ? renderShare(render) : Option.none<number>();
  const percent = Option.getOrNull(Option.map(share, (value) => Math.round(value * 100)));
  const progress = rendering ? render.progress : undefined;
  const start = rendering ? render.startedAt : since;
  const now = useNow(start > 0);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-5 overflow-hidden py-2">
      <RenderImage
        key={render?.status === "failed" || render?.status === "stopped" ? "ended" : "active"}
        preview={render?.status === "done" ? undefined : still}
      >
        <ScenePlan item={item} subject={run.subject} batch={scene?.batch} />
      </RenderImage>
      <div
        className={cn("flex max-w-full shrink-0 flex-col gap-2 px-2 text-sm", rendering && "w-lg")}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              "size-2 shrink-0 rounded-full",
              waiting ? "bg-brand" : "reading-breathe bg-muted-foreground",
            )}
          />
          <output className="truncate font-medium">
            {scene && shot && !waiting ? t.scenes.label(scene.index, shot.title, status) : status}
          </output>
          {progress?.unit === "frames" &&
          progress.done !== undefined &&
          progress.total !== undefined ? (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {t.render.frames(progress.done, progress.total)}
            </span>
          ) : null}
          {render?.label ? (
            <span className="truncate text-muted-foreground">{render.label}</span>
          ) : null}
          {rendering ? (
            <Button size="xs" variant="ghost" className="ml-auto" onClick={view.stop}>
              <CircleStopIcon data-icon="inline-start" />
              {t.render.stop}
            </Button>
          ) : start > 0 ? (
            <span className="text-muted-foreground tabular-nums">{spanTime(now - start)}</span>
          ) : null}
        </div>
        {percent !== null ? <Progress aria-label={t.render.rendering} value={percent} /> : null}
        {rendering ? (
          <div className="flex justify-between gap-2 text-xs text-muted-foreground tabular-nums">
            <span>{t.render.elapsed(spanTime(now - start))}</span>
            {percent !== null ? <span>{t.item.overall(percent)}</span> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ScenePlan({
  item,
  subject,
  batch,
}: {
  item: ItemDetail;
  subject: string | undefined;
  batch: string | undefined;
}) {
  const t = useMessages();
  const shots = shotsOf(item.docs["shotlist.md"] ?? "");
  const script = item.docs["script.md"]?.trim();
  const excerpt = script || item.doc.hook?.trim();

  const request = subject
    ? item.doc.feedback.find((entry) => entry.id === subject)
    : item.doc.feedback.at(-1);

  const plan = request?.creative?.kind === "produce" ? request.creative.plan : undefined;

  if (plan && request) {
    const track = item.sequence;
    const root = item.dir.slice(0, -item.id.length);

    const current =
      track?.active &&
      track.parent === item.id &&
      track.scenes.length === plan.shots.length &&
      (track.batch === batch ||
        track.scenes.some((s) => s.version && s.version >= Date.parse(request.at)));

    return (
      <div className="grid max-h-full w-lg max-w-full gap-3 overflow-y-auto p-3">
        <h3 className="text-sm font-semibold">{plan.title}</h3>
        <ol className="grid grid-cols-3 gap-2">
          {plan.shots.map((shot, i) => {
            const scene = current ? track.scenes[i] : undefined;

            const heading = shotHeadline(shot);

            return (
              <li key={i} className="grid min-w-0 content-start gap-1">
                <div
                  className={cn(
                    "relative grid aspect-video place-items-center overflow-hidden rounded-xl bg-muted text-2xl",
                    scene?.busy && "ring-2 ring-brand",
                  )}
                >
                  {scene?.version !== undefined ? (
                    <SceneThumbnail
                      src={fileUrl(root + scene.id + "/" + SCENE_FILE, scene.version)}
                    />
                  ) : shot.frame ? (
                    <StyleArtwork frame={shot.frame} title={shot.visual} />
                  ) : validDrawing(shot.drawing) ? (
                    <Sketch path={shot.drawing} title={shot.visual} className="size-full" />
                  ) : (
                    shot.sketch
                  )}
                  <span className="absolute top-1 left-1 rounded-md bg-background/90 px-1.5 text-xs tabular-nums">
                    {i + 1}
                  </span>
                </div>
                <p className="line-clamp-2 text-xs" title={heading}>
                  {heading}
                </p>
                {shot.line.trim() !== "" && (
                  <p className="line-clamp-2 text-xs text-muted-foreground" title={shot.line}>
                    {shot.line.trim()}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    );
  }

  if (shots.length === 0 && !excerpt) return <StackMark working />;

  return (
    <div className="flex min-h-0 w-lg max-w-full min-w-0 flex-col gap-5 px-3 motion-safe:animate-in motion-safe:duration-300 motion-safe:fade-in">
      <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
        {shots.length > 0 ? (
          <ClapperboardIcon className="size-4" />
        ) : (
          <TextQuoteIcon className="size-4" />
        )}
        {shots.length > 0 ? t.item.shots : script ? t.item.script : t.item.hook}
      </div>
      <SelectionArea className="min-h-0 overflow-auto text-base/relaxed wrap-anywhere">
        {shots.length > 0 ? (
          <ol className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-4">
            {shots.map(({ time, text }, index) => (
              <li key={index} className="col-span-2 grid grid-cols-subgrid items-baseline">
                {time ? (
                  <span className="rounded-lg bg-muted px-2 py-0.5 text-xs text-muted-foreground tabular-nums">
                    {time}
                  </span>
                ) : null}
                <span className={time ? "break-keep" : "col-span-2 break-keep"}>{text}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="whitespace-pre-line">{excerpt}</p>
        )}
      </SelectionArea>
    </div>
  );
}
