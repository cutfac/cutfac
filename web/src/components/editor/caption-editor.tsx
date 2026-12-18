import { CheckIcon, MinusIcon, PlusIcon, Trash2Icon, TypeIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

import { type Caption, LiveComposition, secondsAt } from "../../../../src/core/composition.ts";
import { q, send, request } from "../../api/client.ts";
import { useMessages } from "../../i18n/index.ts";
import {
  addCaption,
  captionsAt,
  editCaption,
  matchesCaptionBase,
  moveCaption,
  withCaption,
  validTitle,
  type CaptionEdit,
} from "../../lib/caption-edit.ts";
import type { LiveFilm } from "../../lib/composition-preview.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { sendFailed } from "../../lib/notify.ts";
import type { Player } from "../../lib/player.ts";
import { formatEdge } from "../../lib/time.ts";

interface CaptionProps {
  doc: LiveFilm;
  player: Player;
}

export function CaptionMenu({ doc, player }: CaptionProps) {
  const [time, setTime] = useState<number>();
  const [target] = useSessionField("target");
  const session = useEditorSession();
  const t = useMessages().render;
  const visible = time === undefined ? [] : captionsAt(doc.film, time);

  const start = (draft: CaptionEdit) => session.beginCaption(draft, time);

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) {
          player.pause();
          setTime(player.getState().time);
        }
      }}
    >
      <DropdownMenuTrigger render={<Button variant="soft" size="xs" title={t.editCaption} />}>
        <TypeIcon data-icon="inline-start" />
        {t.captions}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {visible.map(({ shot, caption }) => (
          <DropdownMenuItem
            key={caption.id}
            onClick={() => start(editCaption(doc, target, shot, caption))}
          >
            <TypeIcon />
            <span className="truncate">{caption.text}</span>
          </DropdownMenuItem>
        ))}
        {visible.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuItem
          onClick={() => start(addCaption(doc, target, time ?? 0, t.insertCaption))}
        >
          <PlusIcon />
          {t.addCaption}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface Footage {
  id: string;
  dir: string;
  name: string;
}

export function AddOverlay({ file, player }: { file: Footage; player: Player }) {
  const [opening, setOpening] = useState(false);
  const [target] = useSessionField("target");
  const session = useEditorSession();
  const t = useMessages().render;

  async function start() {
    const { id, dir, name } = file;
    player.pause();
    const time = player.getState().time;
    setOpening(true);

    try {
      const live = await request(
        LiveComposition,
        "/api/item/composition/source" + q(id) + "&media=" + encodeURIComponent(name),
      );

      const draft = addCaption({ ...live, id, dir }, target, time, t.insertCaption);
      session.beginCaption({ ...draft, source: name });
    } catch (error) {
      sendFailed(error);
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="flex justify-end">
      <Button size="xs" variant="soft" disabled={opening} onClick={() => void start()}>
        {opening ? <Spinner data-icon="inline-start" /> : <TypeIcon data-icon="inline-start" />}
        {t.addCaption}
      </Button>
    </div>
  );
}

export function CaptionEditor({
  edit,
  doc,
  onFilm,
}: {
  edit: CaptionEdit;
  doc: LiveFilm;
  onFilm: (saved: LiveComposition) => void;
}) {
  const session = useEditorSession();
  const [, setEdit] = useSessionField("caption");
  const t = useMessages().render;
  const { caption, range, base, pending } = edit;
  const { fps } = base.film;
  const input = useRef<HTMLTextAreaElement>(null);
  const conflict = !matchesCaptionBase(edit, doc);
  const empty = !caption.text.trim();
  const remove = empty && edit.shot !== undefined;
  const invalid = !empty && !validTitle(edit);
  const blocked = conflict || invalid || pending || (empty && !remove);
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const change = (next: Partial<Caption>) => setEdit({ ...edit, caption: { ...caption, ...next } });

  const cancel = () => {
    if (pending) return;
    session.cancelCaption();
  };

  async function apply() {
    if (blocked) return;
    setEdit({ ...edit, pending: true });

    try {
      const saved = await send(LiveComposition, "POST", "/api/item/composition" + q(doc.id), {
        revision: base.revision,
        source: edit.source,
        film: withCaption(edit),
      });

      onFilm(saved);
      setEdit(undefined);
    } catch (error) {
      setEdit(edit);
      sendFailed(error);
    }
  }

  const when = `${formatEdge(secondsAt(fps, range.from))}–${formatEdge(secondsAt(fps, range.until))}`;

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <Textarea
          ref={input}
          rows={1}
          disabled={pending}
          maxLength={600}
          aria-label={t.editCaption}
          value={caption.text}
          className="max-h-24 min-h-8 min-w-24 flex-1"
          onChange={(event) => change({ text: event.target.value })}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;

            if (event.key === "Escape") {
              event.stopPropagation();
              cancel();
            }

            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();

              if (!remove) void apply();
            }
          }}
        />
        <input
          type="color"
          disabled={pending}
          className="size-6 shrink-0"
          aria-label={t.color}
          value={caption.color}
          onChange={(e) => change({ color: e.target.value })}
        />
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={t.smaller}
          disabled={pending || caption.size <= 4}
          onClick={() => change({ size: Math.max(4, caption.size - 4) })}
        >
          <MinusIcon />
        </Button>
        <span className="text-xs tabular-nums">{caption.size}</span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={t.larger}
          disabled={pending || caption.size >= 512}
          onClick={() => change({ size: Math.min(512, caption.size + 4) })}
        >
          <PlusIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={pending}
          aria-label={t.cancel}
          onClick={cancel}
        >
          <XIcon />
        </Button>
        <Button size="xs" disabled={blocked} onClick={() => void apply()}>
          {pending ? (
            <Spinner data-icon="inline-start" />
          ) : remove ? (
            <Trash2Icon data-icon="inline-start" />
          ) : (
            <CheckIcon data-icon="inline-start" />
          )}
          {pending ? t.saving : remove ? t.deleteCaption : t.apply}
        </Button>
      </div>
      {conflict || invalid ? (
        <span className="text-xs text-destructive" role="alert">
          {conflict ? t.stale : t.tooLong}
        </span>
      ) : (
        <span className="text-center text-xs text-muted-foreground">
          {when} · {t.dragCaption}
        </span>
      )}
    </div>
  );
}

export function CaptionDrag({ edit, player }: { edit: CaptionEdit; player: Player }) {
  const [, setEdit] = useSessionField("caption");
  const drag = useRef<{ x: number; y: number; initial: CaptionEdit } | undefined>(undefined);
  const t = useMessages().render;

  const begin = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    player.pause();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, initial: edit };
  };

  return (
    <button
      type="button"
      disabled={edit.pending}
      aria-label={t.dragCaption}
      title={t.dragCaption}
      className="absolute inset-0 z-10 cursor-move touch-none rounded-3xl ring-2 ring-brand/60 ring-inset hover:ring-brand"
      onPointerDown={begin}
      onPointerMove={(e) => {
        e.stopPropagation();

        if (!drag.current) return;
        const { x, y, initial } = drag.current;
        const { width, height } = e.currentTarget.getBoundingClientRect();
        setEdit({
          ...edit,
          caption: moveCaption(initial, (e.clientX - x) / width, (e.clientY - y) / height),
        });
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
      }}
      onKeyDown={(e) => {
        const { width, height } = edit.base.film;
        const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
        const dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");

        if (dx || dy) {
          e.preventDefault();
          e.stopPropagation();
          setEdit({ ...edit, caption: moveCaption(edit, dx / width, dy / height) });
        }
      }}
    />
  );
}
