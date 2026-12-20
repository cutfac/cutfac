import { XIcon } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { useMessages } from "../../i18n/index.ts";
import { cutTimeLabels, shotPlaces, usePlanFilm } from "../../lib/plan-time.ts";
import type { Beat, StoryTarget } from "../../lib/storyboard.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { shownPlan } from "./creative-page.ts";
import { LineOverrun } from "./line-overrun.tsx";
import { usePlanning } from "./planning-context.ts";
import { AreaMark } from "./stage-marks.tsx";
import { useStoryInteraction } from "./story-interaction.tsx";
import { useStorySelection } from "./story-selection.ts";
import { StoryDrawing } from "./story-shot.tsx";
import { StyleArtwork, StyleLayers } from "./style-artwork.tsx";

function Playhead({ beats }: { beats: readonly Beat[] }) {
  const t = useMessages().story;
  const { state, dispatch } = useStoryInteraction();
  const { page, item } = usePlanning()!;
  const view = useCanvasWindow();
  const { index, origin, position } = state.context;
  const playing = state.matches({ ready: "playing" });

  const shown = shownPlan(page, state.matches({ ready: "comparing" }));
  const film = usePlanFilm(item, shown);
  const beat = beats[index]!;
  const [now, setNow] = useState(() => performance.now());

  const current = useCallback((button: HTMLButtonElement | null) => {
    button?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);

  const total = beats.at(-1)!.end;

  const seconds = Math.max(
    beat.start,
    Math.min(beat.end, (playing ? now - origin : position) / 1000),
  );

  const fraction = (seconds - beat.start) / (beat.end - beat.start);

  useEffect(() => {
    if (!playing) return;
    const tick = () => setNow(performance.now());
    tick();
    const id = view.setInterval(tick, 50);

    return () => view.clearInterval(id);
  }, [view, playing]);

  return (
    <div className="flex min-w-0 items-center gap-4">
      <fieldset
        disabled={state.matches({ ready: "asking" }) || state.matches("submitting")}
        aria-label={t.pacing}
        className="flex min-w-0 flex-1 gap-1 overflow-x-auto py-1"
      >
        {beats.map(({ number, shot, start, end }, i) => {
          const time = cutTimeLabels(shotPlaces(film, shot), start, end, t);

          return (
            <button
              type="button"
              key={shot.id ?? number}
              ref={index === i ? current : undefined}
              title={t.seek(number) + " · " + time.title}
              aria-label={t.seek(number)}
              aria-current={i === index ? "step" : undefined}
              onClick={() => dispatch({ type: "seek", index: i })}
              className={cn(
                "relative h-8 min-w-8 grow-(--length) basis-0 overflow-hidden rounded-lg text-xs font-medium tabular-nums outline-none hover:bg-foreground/15 focus-visible:ring-2 focus-visible:ring-selection focus-visible:ring-inset",
                i === index ? "bg-brand/25" : "bg-foreground/5",
              )}
              style={{ "--length": shot.seconds }}
            >
              <span>{String(number).padStart(2, "0")}</span>
              {i <= index && (
                <span
                  aria-hidden
                  className="absolute inset-x-0 bottom-0 h-1 origin-left scale-x-(--fraction) bg-brand"
                  style={{ "--fraction": i < index ? 1 : fraction }}
                />
              )}
            </button>
          );
        })}
      </fieldset>
      <span className="shrink-0 text-sm tabular-nums">
        {seconds.toFixed(1)} / {total}
        {t.seconds}
      </span>
    </div>
  );
}

export function StoryPlayer({
  beats,
  choose,
  blocked,
  children,
}: {
  children: ReactNode;
  beats: readonly Beat[];
  choose: (target: StoryTarget | undefined) => void;
  blocked: boolean;
}) {
  const t = useMessages().story;
  const { state, dispatch } = useStoryInteraction();
  const { page, item } = usePlanning()!;
  const beat = beats[state.context.index];
  const paused = state.matches({ ready: "paused" }) || state.matches({ ready: "asking" });

  const shown = shownPlan(page, state.matches({ ready: "comparing" }));
  const film = usePlanFilm(item, shown);

  const isolate = state.context.layer;

  function close() {
    // Cancel clears an active mark first, leaving the player paused.
    if (state.matches({ ready: "asking" })) dispatch({ type: "cancel" });
    dispatch({ type: "cancel" });
  }

  function mark(target: StoryTarget | undefined) {
    if (!isolate || !target) return choose(target);
    choose({ ...target, subjects: isolate, region: target.region ?? { x: 0, y: 0, w: 1, h: 1 } });
  }

  const { events, outline } = useStorySelection(
    blocked,
    undefined,
    mark,
    () => dispatch({ type: "pause" }),
    paused,
    true,
  );

  if (!beat) return null;
  const { shot, number, start, end } = beat;
  const time = cutTimeLabels(shotPlaces(film, shot), start, end, t);
  const picture = shot.frame && isolate ? shot.frame : (shot.still ?? shot.frame);
  const ratio = picture === undefined ? 15 / 8 : picture.width / picture.height;

  return (
    <div className="@container/player absolute inset-0 grid grid-rows-[minmax(0,1fr)_auto] gap-3 bg-card p-4">
      <Button
        size="icon-sm"
        variant="ghost"
        className="absolute top-3 right-3 z-10"
        aria-label={t.close}
        title={t.close}
        disabled={state.matches("submitting")}
        onClick={close}
      >
        <XIcon />
      </Button>
      <div
        className={cn(
          "mx-auto grid w-full items-center gap-4 overflow-y-auto @3xl:grid-rows-1 @3xl:gap-8",
          ratio < 1
            ? "max-w-4xl @3xl:grid-cols-2"
            : "max-w-6xl @3xl:grid-cols-[minmax(0,2fr)_minmax(15rem,1fr)]",
        )}
      >
        <div className="flex min-h-0 items-center @3xl:@container-size @3xl:h-full">
          <div
            data-story-shot={number}
            style={{ "--ratio": ratio }}
            className="relative mx-auto aspect-(--ratio) w-[min(100%,55dvh*var(--ratio))] touch-none overflow-hidden rounded-3xl @3xl/player:w-[min(100cqw,100cqh*var(--ratio))]"
            {...events}
          >
            <button
              data-story-frame
              type="button"
              disabled={blocked}
              aria-label={t.pick(number)}
              aria-pressed
              className="relative flex size-full cursor-crosshair items-center justify-evenly overflow-hidden rounded-3xl bg-muted text-7xl leading-none outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-selection focus-visible:ring-inset"
              onClick={(event) => {
                if (event.detail === 0) mark({ selected: [number] });
              }}
            >
              {shot.frame && isolate ? (
                <StyleArtwork frame={shot.frame} title={isolate} isolate={isolate} />
              ) : (
                <StoryDrawing key={shot.id ?? number} shot={shot} />
              )}
            </button>
            {outline ? (
              <AreaMark box={outline} look="draft" />
            ) : (
              state.context.selection?.region && (
                <AreaMark box={state.context.selection.region} look="set" />
              )
            )}
          </div>
        </div>
        <div className="flex min-h-0 min-w-0 flex-col justify-center gap-4 @3xl:max-h-full">
          <SelectionArea
            key={number}
            className="grid min-h-0 content-start gap-3 overflow-auto text-sm leading-relaxed wrap-anywhere break-keep"
          >
            <p className="flex items-center gap-2 text-muted-foreground tabular-nums">
              <span className="shrink-0 rounded-lg bg-brand px-2 py-0.5 font-semibold text-brand-foreground">
                {t.selection(String(number))}
              </span>
              <span className="min-w-0" title={time.title}>
                {time.label}
              </span>
              <LineOverrun shot={shot} />
              {shot.frame && (
                <span className="ml-auto shrink-0 text-xs">
                  {t.layerCount(shot.frame.layers.length)}
                </span>
              )}
            </p>
            {shot.line && <p className="text-xl font-semibold whitespace-pre-wrap">{shot.line}</p>}
            <p className="text-base whitespace-pre-wrap">{shot.visual}</p>
            {shot.purpose && <p className="text-muted-foreground">{shot.purpose}</p>}
          </SelectionArea>
          {shot.frame && state.matches({ ready: "paused" }) && <StyleLayers frame={shot.frame} />}
          {children}
        </div>
      </div>
      <Playhead beats={beats} />
    </div>
  );
}
