import { Option } from "effect";
import { XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";

import type { Composition } from "../../../../src/core/composition.ts";
import type { Shot } from "../../../../src/core/storyboard.ts";
import type { StyleCheckView } from "../../../../src/core/styleCheckSchema.ts";
import { shotFrameRanges } from "../../../../src/core/styleFrameCheck.ts";
import type { ItemDetail } from "../../api.ts";
import { StaleRevisionError } from "../../api/client.ts";
import { chooseStyleFrame, getStyleCheck } from "../../api/styleCheck.ts";
import { useMessages } from "../../i18n/index.ts";
import { frameTime } from "../../lib/cut-map.ts";
import { filmStore } from "../../lib/film-store.ts";
import { itemStore, StaleWrite } from "../../lib/item-store.ts";
import { sendFailed } from "../../lib/notify.ts";
import { usePlayer, type Player } from "../../lib/player.ts";
import { isOnCheckedFrame, layerOutlines, type OutlineBox } from "../../lib/style-check-outline.ts";
import { styleCheckReason } from "../../lib/style-check-reason.ts";
import { formatTime } from "../../lib/time.ts";
import { LayerOutlines } from "./layer-outlines.tsx";
import { StoryDrawing } from "./story-shot.tsx";
import { StyleArtwork } from "./style-artwork.tsx";

interface FrameRun {
  readonly from: number;
  readonly until: number;
}

/** Integer planned frames of `shotId` that still play in the film, as sorted, merged runs. */
function presentFrames(film: Composition, shotId: string): FrameRun[] {
  if (shotId === "") return [];

  const spans = shotFrameRanges(film, shotId)
    .map((range) => ({
      from: Math.ceil(range.from - 1e-9),
      until: Math.ceil(range.until - 1e-9),
    }))
    .filter((run) => run.until > run.from);

  const runs: { from: number; until: number }[] = [];

  for (const span of spans) {
    const last = runs.at(-1);

    if (last !== undefined && span.from <= last.until)
      last.until = Math.max(last.until, span.until);
    else runs.push({ ...span });
  }

  return runs;
}

const runLength = (runs: readonly FrameRun[]) =>
  runs.reduce((total, run) => total + run.until - run.from, 0);

function runIndex(runs: readonly FrameRun[], frame: number | undefined): number {
  if (frame === undefined) return 0;
  let index = 0;

  for (const run of runs) {
    if (frame >= run.from && frame < run.until) return index + frame - run.from;
    index += run.until - run.from;
  }

  return 0;
}

function frameAt(runs: readonly FrameRun[], index: number): number | undefined {
  let cursor = index;

  for (const run of runs) {
    const count = run.until - run.from;

    if (cursor < count) return run.from + cursor;
    cursor -= count;
  }

  return undefined;
}

const hasFrame = (runs: readonly FrameRun[], frame: number) =>
  runs.some((run) => frame >= run.from && frame < run.until);

function closestFrame(runs: readonly FrameRun[], frame: number): number | undefined {
  let best: number | undefined;
  let distance = Infinity;

  for (const run of runs) {
    const candidate = frame < run.from ? run.from : frame >= run.until ? run.until - 1 : frame;
    const gap = Math.abs(candidate - frame);

    if (gap < distance) {
      distance = gap;
      best = candidate;
    }
  }

  return best;
}

function middleFrame(runs: readonly FrameRun[]): number | undefined {
  const total = runLength(runs);

  return total === 0 ? undefined : frameAt(runs, Math.floor((total - 1) / 2));
}

interface CutCompareProps {
  item: ItemDetail;
  player: Player;
  film: Composition;
  revision: string;
  production: string;
  number: number;
  shot: Shot;
  onClose: () => void;
  onVideoOutlines?: ((boxes: readonly OutlineBox[]) => void) | undefined;
}

/** The cut's style frame beside the video: pick the frame that should match it. */
export function CutCompare({
  item,
  player,
  film,
  revision,
  production,
  number,
  shot,
  onClose,
  onVideoOutlines,
}: CutCompareProps) {
  const t = useMessages().strip;
  const shotId = shot.id ?? "";
  const [frame, setFrame] = useState<number | undefined>(undefined);
  const [savingFrame, setSavingFrame] = useState<number>();
  const saving = frame !== undefined && savingFrame === frame;
  const [reload, setReload] = useState(0);

  const checkFor = useMemo(
    () => ({ id: item.id, owner: item.doc.created ?? "", production, revision, reload }),
    [item.id, item.doc.created, production, revision, reload],
  );

  const [check, setCheck] = useState<{ key: typeof checkFor; view: StyleCheckView | null }>();
  const view = check?.key === checkFor ? check.view : undefined;
  const latest = useRef<{ revision: string } | undefined>(undefined);
  const started = useRef(false);
  const runs = useMemo(() => presentFrames(film, shotId), [film, shotId]);
  const total = runLength(runs);

  useEffect(() => player.pause(), [player]);

  const openAt = useEffectEvent((next: StyleCheckView | null, initial: boolean) => {
    player.pause();
    const saved = next?.saved?.shots.find((entry) => entry.shot === shotId);
    const current = next?.current.find((entry) => entry.shot === shotId);
    const preferred = current?.frame ?? saved?.frame;

    const chosen =
      initial || frame === undefined
        ? preferred === undefined
          ? middleFrame(runs)
          : closestFrame(runs, preferred)
        : hasFrame(runs, frame)
          ? frame
          : closestFrame(runs, frame);

    if (chosen === undefined) {
      setFrame(undefined);

      return;
    }

    setFrame(chosen);
    const seconds = Option.getOrUndefined(frameTime(film, shotId, chosen));

    if (seconds !== undefined) player.seek(seconds);
  });

  useEffect(() => {
    const initial = !started.current;
    const requested = { revision: checkFor.revision };
    latest.current = requested;
    started.current = true;

    const show = (next: StyleCheckView | null) => {
      if (requested !== latest.current) return;
      setSavingFrame(undefined);
      setCheck({ key: checkFor, view: next });
      openAt(next, initial);
    };

    getStyleCheck(checkFor.id, checkFor.production).then(show, () => show(null));

    return () => {
      latest.current = undefined;
    };
  }, [checkFor]);

  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;

    if (event.target instanceof Element && event.target.closest("[role='dialog']") !== null) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onEscape(event);

    window.addEventListener("keydown", listener, true);

    return () => window.removeEventListener("keydown", listener, true);
  }, []);

  const currentShot = view?.current.find((entry) => entry.shot === shotId);
  const savedShot = view?.saved?.shots.find((entry) => entry.shot === shotId);
  const chosenBy = currentShot?.by ?? savedShot?.by;
  const representative = currentShot?.frame ?? savedShot?.frame;
  const previewing = representative !== undefined && frame !== representative;

  const byLabel =
    chosenBy === "agent"
      ? t.byAgent
      : chosenBy === "user"
        ? t.byUser
        : chosenBy === undefined
          ? undefined
          : t.byAuto;

  const seconds =
    frame === undefined ? undefined : Option.getOrUndefined(frameTime(film, shotId, frame));

  const loading = view === undefined;

  const timeLabel =
    seconds === undefined
      ? loading
        ? ""
        : t.noFrames
      : previewing
        ? `${formatTime(seconds)} · ${t.preview}`
        : byLabel !== undefined
          ? `${formatTime(seconds)} · ${byLabel}`
          : formatTime(seconds);

  const order = shot.frame?.layers.map((layer) => layer.id) ?? [];

  const differs = currentShot?.state === "differs";

  const checkedTime =
    currentShot === undefined
      ? undefined
      : Option.getOrUndefined(frameTime(film, shotId, currentShot.frame));

  const onCheckedFrame = usePlayer(player, (state) =>
    isOnCheckedFrame(state.time, checkedTime, film.fps),
  );

  const showing = !previewing && onCheckedFrame;

  const status =
    currentShot === undefined
      ? undefined
      : currentShot.state === "matches"
        ? t.matches
        : currentShot.state === "changed"
          ? t.changedStatus
          : styleCheckReason(currentShot, order, t) || t.differs;

  const outlines = useMemo(
    () => layerOutlines(differs && showing ? currentShot : undefined, film),
    [differs, showing, currentShot, film],
  );

  useEffect(() => {
    onVideoOutlines?.(outlines.video);
  }, [onVideoOutlines, outlines.video]);

  useEffect(() => () => onVideoOutlines?.([]), [onVideoOutlines]);

  const picture = shot.frame ?? shot.still;
  const ratio = picture === undefined ? 15 / 8 : picture.width / picture.height;

  async function save() {
    if (!view?.revision || frame === undefined || shot.id === undefined || saving) return;
    const requested = { revision, frame };
    latest.current = requested;
    setSavingFrame(frame);

    try {
      const ifMatch = { owner: checkFor.owner, style: view.revision, film: revision };

      const next = await chooseStyleFrame(item.id, { production, shot: shot.id, frame }, ifMatch);
      itemStore(item.id, item).reload();

      if (requested === latest.current) setCheck({ key: checkFor, view: next });
    } catch (cause) {
      if (requested !== latest.current) return;

      if (cause instanceof StaleRevisionError) {
        itemStore(item.id, item).reload();
        filmStore(item.id).reload();
        setReload((value) => value + 1);
        sendFailed(new StaleWrite());
      } else sendFailed(cause);
    } finally {
      if (requested === latest.current) setSavingFrame(undefined);
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <header className="flex min-h-6 items-center gap-2 text-xs">
        <span className="min-w-0 truncate font-medium">{t.compareTitle(number)}</span>
        <Button
          size="icon-xs"
          variant="ghost"
          className="ml-auto shrink-0"
          aria-label={t.close}
          title={t.close}
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </header>
      <div className="@container-size flex min-h-0 flex-1 items-center justify-center">
        <div
          style={{ "--ratio": ratio }}
          className="relative flex aspect-(--ratio) w-[min(100cqw,100cqh*var(--ratio))] items-center justify-evenly overflow-hidden rounded-3xl bg-muted text-5xl leading-none"
        >
          {shot.frame ? (
            <StyleArtwork frame={shot.frame} title={shot.visual} />
          ) : (
            <StoryDrawing shot={shot} />
          )}
          <LayerOutlines boxes={outlines.style} />
        </div>
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 text-xs">
        <input
          type="range"
          min={0}
          max={Math.max(0, total - 1)}
          step={1}
          value={runIndex(runs, frame)}
          disabled={total === 0 || loading}
          aria-label={t.frameRange}
          onChange={(event) => {
            const next = frameAt(runs, Number(event.currentTarget.value));

            if (next === undefined) return;

            player.pause();
            setFrame(next);
            const at = Option.getOrUndefined(frameTime(film, shotId, next));

            if (at !== undefined) player.seek(at);
          }}
          className="h-4 w-full accent-brand disabled:opacity-50"
        />
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-muted-foreground tabular-nums">{timeLabel}</span>
          <Button
            size="xs"
            variant="outline"
            className="ml-auto shrink-0"
            disabled={saving || !view?.revision || frame === undefined || shot.id === undefined}
            onClick={() => void save()}
          >
            {saving ? t.saving : t.setRepresentative}
          </Button>
        </div>
        {status !== undefined ? (
          <p className={showing ? "text-muted-foreground" : "invisible"}>{status}</p>
        ) : null}
      </div>
    </div>
  );
}
