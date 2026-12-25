import { Option } from "effect";
import { PlayIcon, CircleAlertIcon } from "lucide-react";
import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";

import { type LiveComposition, secondsAt } from "../../../../src/core/composition.ts";
import { useMessages } from "../../i18n/index.ts";
import {
  CompositionPreview,
  type LiveFilm,
  type PreviewFailure,
} from "../../lib/composition-preview.ts";
import { EditorContext } from "../../lib/editor-context.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { FilmStore, filmStore } from "../../lib/film-store.ts";
import { registerFrameCanvas } from "../../lib/frame-capture.ts";
import { LiveState, shownOf } from "../../lib/live.ts";
import type { Player } from "../../lib/player.ts";
import type { PreviewRole } from "../../lib/preview-priority.ts";
import { formatEdge } from "../../lib/time.ts";
import { reviewRanges } from "../../lib/timeline-window.ts";
import { AddOverlay, CaptionMenu, CaptionEditor } from "./caption-editor.tsx";
import { RangeActions, SplitButton } from "./clip-actions.tsx";
import { LayerMenu } from "./clip-layers.tsx";
import type { ClipEditing } from "./use-clip-editing.ts";

export function useComposition(id: string, revision?: string) {
  const session = useContext(EditorContext);
  const live = filmStore(id, session?.item?.id === id ? session.composition : undefined);

  const shown = useMemo(
    () => (revision === undefined ? live : new FilmStore(id, revision)),
    [id, live, revision],
  );

  const state = useSyncExternalStore(shown.subscribe, shown.getSnapshot, shown.getSnapshot);
  const [preview, setPreview] = useState<{ base: typeof state; data: LiveComposition | null }>();

  useLayoutEffect(() => session && live.mirror(session), [live, session]);

  return {
    data: preview?.base === state ? preview.data : Option.getOrUndefined(shownOf(state)),
    error: LiveState.$is("Failed")(state) ? state.error : undefined,
    reload: () => {
      setPreview(undefined);
      shown.reload();
    },
    // A speculative history step belongs to this player, never to the live store.
    setData: (data: LiveComposition | null) => setPreview({ base: state, data }),
  };
}

interface CanvasProps {
  budget?: number;
  previewRole?: PreviewRole;
  doc: LiveFilm;
  player: Player;
}

export function CompositionCanvas({ doc, player, budget, previewRole }: CanvasProps) {
  const t = useMessages().render;
  const session = useContext(EditorContext);
  const previews = session?.player === player ? session.previews : undefined;
  const ref = useRef<HTMLCanvasElement>(null);
  const engine = useRef<CompositionPreview | undefined>(undefined);
  const [failure, setFailure] = useState<PreviewFailure>();
  useLayoutEffect(() => {
    if (!ref.current) return;

    const renderer = new CompositionPreview(
      ref.current,
      player,
      (_, reason) => setFailure(reason),
      budget,
      previews,
      undefined,
      previewRole,
    );

    engine.current = renderer;
    const unregister = registerFrameCanvas(player, ref.current);

    return () => {
      unregister();
      renderer.dispose();
      engine.current = undefined;
      setFailure(undefined);
    };
  }, [player, budget, previews, previewRole]);
  useLayoutEffect(() => engine.current?.update(doc));

  return (
    <>
      <canvas ref={ref} aria-label={t.live} className="size-full" />
      {failure ? (
        <div
          role="alert"
          className="absolute inset-x-2 bottom-2 rounded-lg bg-background/90 p-2 text-xs text-destructive"
        >
          <SelectionArea>{t[failure]}</SelectionArea>
          {failure !== "gpuUnavailable" ? (
            <Button
              variant="ghost"
              size="xs"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => engine.current?.retry()}
            >
              {t.retry}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

interface BarProps {
  clips: ClipEditing;
  onFilm: (next: LiveComposition) => void;
  doc: LiveFilm | undefined;
  error: string | undefined;
  player: Player;
  onSelect: (start: number, end: number) => void;
  locked: boolean;
  past?: boolean;
}

export function CompositionBar({
  doc,
  error,
  player,
  clips,
  onSelect,
  onFilm,
  locked,
  past = false,
}: BarProps) {
  const messages = useMessages();
  const t = messages.render;
  const [edit] = useSessionField("caption");
  const [target, setTarget] = useSessionField("target");

  const caption =
    edit && (past || ((doc || edit.conflict) && !locked && !error)) ? (
      <CaptionEditor doc={doc} edit={edit} past={past} onFilm={onFilm} />
    ) : null;

  if (caption || error)
    return (
      <>
        {caption}
        {error && (
          <SelectionArea>
            <p className="line-clamp-2 text-xs text-destructive" role="alert" title={error}>
              <CircleAlertIcon className="mr-1 inline size-3" />
              {t.invalid} {error}
            </p>
          </SelectionArea>
        )}
      </>
    );

  if (target.lost && !edit)
    return (
      <div className="flex items-center gap-2 text-xs">
        <span role="alert">{t.lostSelection}</span>
        <Button size="xs" variant="soft" disabled={locked} onClick={() => setTarget({})}>
          {t.clearSelection}
        </Button>
      </div>
    );

  if (!doc)
    return clips.file && (clips.canEdit || clips.pending) ? (
      <>
        <div className="flex items-center justify-end gap-2">
          <SplitButton clips={clips} />
          <AddOverlay file={clips.file} player={player} />
        </div>
        <RangeActions clips={clips} />
      </>
    ) : locked ? (
      <div className="min-h-7" />
    ) : null;

  const { film, changes, published } = doc;
  const ranges = reviewRanges(changes);

  return (
    <>
      <div className="flex min-h-7 min-w-0 items-center gap-2 text-xs">
        {past ? null : (
          <output className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
            <span className="size-1.5 rounded-full bg-brand" />
            {clips.pending ? t.saving : published ? t.ready : t.live}
          </output>
        )}
        {ranges.length > 0 ? (
          <span className="shrink-0 text-muted-foreground">{messages.chat.changedRanges}</span>
        ) : null}
        <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {ranges.map(({ from, until }) => {
            const start = secondsAt(film.fps, from);
            const end = secondsAt(film.fps, until);
            const label = `${formatEdge(start)} – ${formatEdge(end)}`;

            return (
              <Button
                key={from}
                size="xs"
                variant="ghost"
                aria-label={t.reviewRange(label)}
                title={t.reviewRange(label)}
                disabled={locked}
                onClick={() => onSelect(start, end)}
              >
                <PlayIcon data-icon="inline-start" />
                {label}
              </Button>
            );
          })}
        </div>
        <SplitButton clips={clips} />
        <LayerMenu doc={doc} clips={clips} player={player} />
        <CaptionMenu doc={doc} player={player} disabled={locked} />
      </div>
      <RangeActions clips={clips} />
    </>
  );
}
