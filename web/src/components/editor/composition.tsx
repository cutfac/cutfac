import { Option, Schema } from "effect";
import { PlayIcon, CircleAlertIcon } from "lucide-react";
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";

import { LiveComposition, secondsAt } from "../../../../src/core/composition.ts";
import { q, request } from "../../api/client.ts";
import { onItemEvent } from "../../api/events.ts";
import { useLive } from "../../hooks.ts";
import { useMessages } from "../../i18n/index.ts";
import { CompositionPreview, type LiveFilm } from "../../lib/composition-preview.ts";
import { EditorContext } from "../../lib/editor-context.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { LiveState } from "../../lib/live.ts";
import type { Player } from "../../lib/player.ts";
import { formatEdge } from "../../lib/time.ts";
import { reviewRanges } from "../../lib/timeline-window.ts";
import { AddOverlay, type Footage, CaptionMenu, CaptionEditor } from "./caption-editor.tsx";

const FilmResponse = Schema.NullOr(LiveComposition);

const decodeFilm = Schema.decodeUnknownOption(Schema.fromJsonString(FilmResponse));

export function useComposition(id: string, revision?: string) {
  const session = useContext(EditorContext);
  const pending = useRef<AbortController | undefined>(undefined);

  const { state, data, reload, setData } = useLive(
    `composition:${id}:${revision ?? ""}`,
    () => {
      pending.current?.abort();
      const next = new AbortController();
      pending.current = next;

      return request(
        FilmResponse,
        "/api/item/composition" +
          q(id) +
          (revision ? `&revision=${encodeURIComponent(revision)}` : ""),
        { signal: next.signal },
      );
    },
    revision === undefined ? session?.composition : undefined,
    id,
  );

  useLayoutEffect(() => {
    if (session && revision === undefined && LiveState.$is("Loaded")(state))
      session.rememberComposition(state.data);
  }, [session, revision, state]);

  useEffect(() => () => pending.current?.abort(), []);

  const refresh = useEffectEvent((payload: string) => {
    if (revision !== undefined) return;
    const film = decodeFilm(payload);

    if (Option.isNone(film)) return reload();
    pending.current?.abort();
    setData(film.value);
  });

  useEffect(
    () =>
      onItemEvent(id, (event) => {
        if (event.type === "composition") refresh(event.data);
      }),
    [id],
  );

  return { data, error: LiveState.$is("Failed")(state) ? state.error : undefined, reload, setData };
}

interface CanvasProps {
  budget?: number;
  doc: LiveFilm;
  player: Player;
}

export function CompositionCanvas({ doc, player, budget }: CanvasProps) {
  const t = useMessages().render;
  const session = useContext(EditorContext);
  const previews = session?.player === player ? session.previews : undefined;
  const ref = useRef<HTMLCanvasElement>(null);
  const engine = useRef<CompositionPreview | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const renderer = new CompositionPreview(ref.current, player, setFailed, budget, previews);
    engine.current = renderer;

    return () => {
      renderer.dispose();
      engine.current = undefined;
    };
  }, [player, budget, previews]);
  useLayoutEffect(() => engine.current?.update(doc), [doc]);

  return (
    <>
      <canvas ref={ref} aria-label={t.live} className="size-full" />
      {failed ? (
        <div
          role="alert"
          className="absolute inset-x-2 bottom-2 rounded-lg bg-background/90 p-2 text-xs text-destructive"
        >
          {t.assetError}
          <Button
            variant="ghost"
            size="xs"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => engine.current?.retry()}
          >
            {t.retry}
          </Button>
        </div>
      ) : null}
    </>
  );
}

interface BarProps {
  file: Footage | undefined;
  onFilm: (next: LiveComposition) => void;
  doc: LiveFilm | undefined;
  error: string | undefined;
  player: Player;
  busy: boolean;
  onSelect: (start: number, end: number) => void;
}

export function CompositionBar({ doc, error, player, busy, onSelect, onFilm, file }: BarProps) {
  const t = useMessages().render;
  const [edit] = useSessionField("caption");
  const [target, setTarget] = useSessionField("target");

  if (error)
    return (
      <SelectionArea>
        <p className="line-clamp-2 text-xs text-destructive" role="alert" title={error}>
          <CircleAlertIcon className="mr-1 inline size-3" />
          {t.invalid} {error}
        </p>
      </SelectionArea>
    );

  if (target.lost && !edit)
    return (
      <div className="flex items-center gap-2 text-xs">
        <span role="alert">{t.lostSelection}</span>
        <Button size="xs" variant="soft" onClick={() => setTarget({})}>
          {t.clearSelection}
        </Button>
      </div>
    );

  if (!doc) return file && !busy ? <AddOverlay file={file} player={player} /> : null;

  if (edit) return <CaptionEditor doc={doc} edit={edit} onFilm={onFilm} />;
  const { film, changes, published } = doc;

  return (
    <div className="flex min-h-7 min-w-0 items-center gap-2 text-xs">
      <output className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
        <span className="size-1.5 rounded-full bg-brand" />
        {published ? t.ready : t.live}
      </output>
      <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
        {reviewRanges(changes).map(({ from, until }) => {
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
              onClick={() => onSelect(start, end)}
            >
              <PlayIcon data-icon="inline-start" />
              {label}
            </Button>
          );
        })}
      </div>
      <CaptionMenu doc={doc} player={player} />
    </div>
  );
}
