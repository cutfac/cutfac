import { Option } from "effect";
import { ChevronDownIcon, ChevronRightIcon, PanelsTopLeftIcon } from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { secondsAt, totalFrames, type Composition } from "../../../../src/core/composition.ts";
import { shotsOf } from "../../../../src/core/shotRef.ts";
import type { Concept, Shot } from "../../../../src/core/storyboard.ts";
import type { ItemDetail } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import type { LiveFilm } from "../../lib/composition-clip.ts";
import { productionFor } from "../../lib/cut-lineage.ts";
import {
  anchorOf,
  cutMap,
  extendRange,
  pieceOf,
  type CutAnchor,
  type CutMapSegment,
} from "../../lib/cut-map.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { usePlayer, type Player } from "../../lib/player.ts";
import { readStored, writeStored } from "../../lib/storage.ts";
import { clampUnit, percent, type CutTarget, type Target } from "../../lib/target.ts";
import type { TimelineWindow } from "../../lib/timeline-window.ts";
import { FilmRowButton } from "./film-row-button.tsx";
import { PlanningEntryButton } from "./planning-entry.tsx";
import { StoryDrawing } from "./story-shot.tsx";
import { useStripDrag } from "./story-strip-drag.ts";
import { stripSegmentLabel } from "./story-strip-labels.ts";
import { StripCompareButton } from "./strip-compare-button.tsx";
import { useOpenCutOnCanvas } from "./use-open-cut.ts";

const STORAGE_KEY = "cutfac.storyStrip";

/** The same guard as the editor's single-key shortcuts: typing keeps its letters. */
const TEXT_ENTRY =
  "input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='dialog'], [role='listbox'], [role='menu']";

const within = (target: EventTarget | null, selector: string) =>
  target instanceof Element && target.closest(selector) !== null;

export interface CompareCut {
  readonly production: string;
  readonly number: number;
  readonly shot: Shot;
}

interface StoryStripProps {
  item: ItemDetail;
  live: LiveFilm | undefined;
  filmError: string | undefined;
  player: Player;
  target: Target;
  retarget: (next: Target) => void;
  onCompare: (cut: CompareCut) => void;
  setItem: (item: ItemDetail) => void;
  editing: boolean;
  merging: boolean;
  previewing: boolean;
}

export function StoryStrip({
  item,
  live,
  filmError,
  player,
  target,
  retarget,
  onCompare,
  setItem,
  editing,
  merging,
  previewing,
}: StoryStripProps) {
  const film = live?.film;

  const production = useMemo(
    () =>
      film === undefined ? Option.none() : productionFor(item.doc.feedback, item.history, film),
    [film, item.doc.feedback, item.history],
  );

  const found = Option.getOrUndefined(production);

  if (film === undefined || live === undefined || found === undefined) return null;

  return (
    <StoryStripView
      item={item}
      live={live}
      filmError={filmError}
      editing={editing}
      merging={merging}
      previewing={previewing}
      setItem={setItem}
      film={film}
      production={found.feedback.id}
      plan={found.plan}
      player={player}
      target={target}
      retarget={retarget}
      onCompare={onCompare}
    />
  );
}

function cutUnder(segments: readonly CutMapSegment[], time: number) {
  for (const segment of segments) {
    if (segment.kind === "extra" || segment.shot.id === undefined) continue;

    if (time < segment.from || time >= segment.until) continue;

    return segment;
  }

  return undefined;
}

function activeSpan(segments: readonly CutMapSegment[], time: number) {
  const segment = cutUnder(segments, time);

  return segment === undefined ? undefined : { from: segment.from, until: segment.until };
}

function StoryStripView({
  item,
  live,
  filmError,
  editing,
  merging,
  previewing,
  setItem,
  film,
  production,
  plan,
  player,
  target,
  retarget,
  onCompare,
}: {
  item: ItemDetail;
  live: LiveFilm;
  filmError: string | undefined;
  editing: boolean;
  merging: boolean;
  previewing: boolean;
  setItem: (item: ItemDetail) => void;
  film: Composition;
  production: string;
  plan: Concept;
  player: Player;
  target: Target;
  retarget: (next: Target) => void;
  onCompare: (cut: CompareCut) => void;
}) {
  const t = useMessages().strip;

  const drag = useStripDrag(item, player, live.revision, {
    output: filmError ? undefined : film.output,
    editing: editing || !!live.editing,
    preview: previewing || merging,
    planning: false,
  });

  const [shown, setShown] = useState(() => readStored(STORAGE_KEY) !== "off");
  const map = useMemo(() => cutMap(film, plan), [film, plan]);
  const segments = map.segments;
  const duration = usePlayer(player, (state) => state.duration);
  const [zoom] = useSessionField("zoom");
  const total = secondsAt(film.fps, totalFrames(film));
  const view: TimelineWindow = zoom ?? { start: 0, end: duration > 0 ? duration : total };
  const span = view.end - view.start;

  const [active, setActive] = useState<{ from: number; until: number } | undefined>(() =>
    activeSpan(segments, player.getState().time),
  );

  const [anchor, setAnchor] = useState<CutAnchor | undefined>(undefined);

  useEffect(() => {
    const update = () => {
      const next = activeSpan(segments, player.getState().time);

      setActive((current) => {
        if (next === undefined) return current === undefined ? current : undefined;

        return current?.from === next.from && current.until === next.until ? current : next;
      });
    };

    update();

    return player.subscribe(update);
  }, [player, segments]);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.code !== "KeyB" || event.repeat) return;

    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;

    if (event.defaultPrevented || within(event.target, TEXT_ENTRY)) return;
    const segment = cutUnder(segments, player.getState().time);

    if (segment === undefined || segment.shot.id === undefined) return;

    if (segment.shot.frame === undefined) return;
    event.preventDefault();
    onCompare({ production, number: segment.number, shot: segment.shot });
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);

    addEventListener("keydown", listener);

    return () => removeEventListener("keydown", listener);
  }, []);

  function toggle() {
    const next = !shown;

    setShown(next);
    writeStored(STORAGE_KEY, next ? "on" : "off");
  }

  function selectSegment(tile: CutTarget, index: number, extend: boolean) {
    if (extend) {
      const from = anchor ?? anchorOf(segments, target, production);
      const range = extendRange(segments, from, index, target);

      if (range !== undefined) {
        const cut = {
          production,
          shot: range.first.shot,
          number: range.first.number,
          start: range.start,
          end: range.end,
        };

        retarget({
          start: range.start,
          end: range.end,
          cut: range.rest === undefined ? cut : { ...cut, rest: range.rest },
        });

        return;
      }
    }

    setAnchor({
      production,
      shot: tile.shot,
      from: tile.start,
      until: tile.end,
    });

    retarget({ start: tile.start, end: tile.end, cut: tile });
  }

  function compareSegment(segment: CutMapSegment) {
    if (segment.kind === "extra" || segment.shot.id === undefined) return;

    if (segment.shot.frame === undefined) return;

    onCompare({ production, number: segment.number, shot: segment.shot });
  }

  function isSelectedAt(index: number, segment: CutMapSegment) {
    if (segment.kind === "extra" || segment.shot.id === undefined) return false;

    const cut = target.cut;

    if (cut === undefined) return false;
    const piece = pieceOf(segments, index);

    return (
      cut.production === production &&
      target.start === cut.start &&
      target.end === cut.end &&
      segment.from >= cut.start &&
      segment.until <= cut.end &&
      shotsOf(cut).some((entry) => entry.shot === segment.shot.id) &&
      (cut.piece === undefined ||
        (piece !== undefined && piece.index === cut.piece.index && piece.count === cut.piece.count))
    );
  }

  const selected = segments.find((segment, index) => isSelectedAt(index, segment));
  const openCut = useOpenCutOnCanvas(item, target, editing || previewing);

  return (
    <section aria-label={t.strip} className="flex min-w-0 shrink-0 flex-col gap-1 select-none">
      <div className="flex min-h-5 min-w-0 items-center gap-2 text-xs">
        <span className="shrink-0 font-medium text-muted-foreground">{t.strip}</span>
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
          {map.missing.map(({ number }) => (
            <span
              key={number}
              title={t.missingTip}
              className="min-w-0 truncate rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
            >
              {t.missingCut(number)}
            </span>
          ))}
        </div>
        {selected !== undefined &&
        selected.kind !== "extra" &&
        selected.shot.frame !== undefined ? (
          <StripCompareButton number={selected.number} compare={() => compareSegment(selected)} />
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {Option.isSome(openCut) ? (
            <Button size="xs" variant="ghost" title={t.openOnCanvasTip} onClick={openCut.value}>
              <PanelsTopLeftIcon />
              {t.openOnCanvas}
            </Button>
          ) : (
            <PlanningEntryButton
              item={item}
              size="xs"
              variant="ghost"
              blocked={editing || merging || previewing}
            />
          )}
          <FilmRowButton
            item={item}
            live={live}
            editing={editing}
            merging={merging}
            previewing={previewing}
            setItem={setItem}
            size="xs"
            variant="ghost"
          />
          <button
            type="button"
            aria-expanded={shown}
            aria-label={shown ? t.hide : t.show}
            title={shown ? t.hide : t.show}
            onClick={toggle}
            className="flex h-5 shrink-0 items-center gap-0.5 rounded-md px-1 text-xs text-muted-foreground outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-selection"
          >
            {shown ? (
              <ChevronDownIcon className="size-3" />
            ) : (
              <ChevronRightIcon className="size-3" />
            )}
            {shown ? t.hide : t.show}
          </button>
        </div>
      </div>
      {shown ? (
        <div className="relative h-8 overflow-hidden rounded-2xl bg-muted">
          {span > 0
            ? segments.map((segment, index) => {
                const left = clampUnit((segment.from - view.start) / span);
                const right = clampUnit((segment.until - view.start) / span);

                if (right <= left) return null;
                const position = { "--start": percent(left), "--width": percent(right - left) };

                if (segment.kind === "extra")
                  return (
                    <div
                      key={`extra-${index}`}
                      aria-hidden="true"
                      style={position}
                      className="pointer-events-none absolute inset-y-0.5 left-(--start) w-(--width) min-w-0.5 rounded-lg bg-foreground/5"
                    />
                  );

                const label = stripSegmentLabel(segments, index, t);

                if (label === undefined || segment.shot.id === undefined) return null;

                const piece = pieceOf(segments, index);

                const tile = {
                  production,
                  shot: segment.shot.id,
                  number: segment.number,
                  start: segment.from,
                  end: segment.until,
                  ...(piece && { piece }),
                };

                const isActive = active?.from === segment.from && active.until === segment.until;
                const isSelected = isSelectedAt(index, segment);

                return (
                  <button
                    key={`${segment.kind}-${segment.number}-${segment.from}-${index}`}
                    type="button"
                    title={label.title}
                    aria-label={label.ariaLabel}
                    style={position}
                    {...drag(isSelected && target.cut?.rest ? target.cut : tile)}
                    onClick={(event) => selectSegment(tile, index, event.shiftKey)}
                    onDoubleClick={(event) => {
                      event.preventDefault();
                      selectSegment(tile, index, false);
                      compareSegment(segment);
                    }}
                    className={cn(
                      "absolute inset-y-0.5 left-(--start) flex w-(--width) min-w-1 items-center gap-1 overflow-hidden rounded-lg px-1 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-selection",
                      segment.kind === "cut"
                        ? "bg-background text-foreground hover:bg-muted/60"
                        : "bg-muted-foreground/15 text-muted-foreground hover:bg-muted-foreground/20",
                      isSelected && "bg-selection/15",
                      isActive && "ring-2 ring-brand ring-inset",
                    )}
                  >
                    {segment.kind === "cut" ? (
                      <>
                        <span className="pointer-events-none flex size-5 shrink-0 items-center justify-evenly overflow-hidden rounded-md bg-muted text-xs leading-none">
                          <StoryDrawing shot={segment.shot} />
                        </span>
                        <span className="shrink-0 font-medium tabular-nums">{segment.number}</span>
                      </>
                    ) : (
                      <span className="truncate font-medium">{label.label}</span>
                    )}
                  </button>
                );
              })
            : null}
        </div>
      ) : null}
    </section>
  );
}
