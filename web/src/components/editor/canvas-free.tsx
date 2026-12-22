import { useViewportStore, type Node, type NodeProps } from "@xyflow/react";
import { GripVerticalIcon, Trash2Icon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import type { CanvasOp, PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import { fileUrl, type Reference } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { itemStore } from "../../lib/item-store.ts";
import {
  PLAYING_CUT_LOW_ZOOM,
  playingCutOutline,
  playingCutRing,
  usePlayingCut,
} from "../../lib/playing-cut.ts";
import {
  NOTE_FONT,
  NOTE_LABEL_FONT,
  NOTE_LABEL_MIN_SCREEN_FONT,
  NOTE_MIN_SCREEN_FONT,
  readableFontSize,
  type CanvasFreeItem,
  type CanvasNote,
  type CanvasReference,
} from "./canvas-board.ts";
import { ReadOnlyCut } from "./canvas-cut.tsx";
import { usePlanning } from "./planning-context.ts";

export type FreeFlowNode = Node<
  {
    item: CanvasFreeItem;
    locked: boolean;
    canDrag: boolean;
    selected: boolean;
    select: (shift: boolean) => void;
    removeOps: () => CanvasOp[];
  },
  "free"
>;

type SendOps = (ops: readonly CanvasOp[], before?: PlanningCanvas) => Promise<boolean>;

const DRAG_SLOP = 1;

function listenGrip(
  view: Window,
  event: ReactPointerEvent<HTMLElement>,
  select: (shift: boolean) => void,
): () => void {
  const pointerId = event.pointerId;
  const origin = { x: event.clientX, y: event.clientY };
  const shift = event.shiftKey;

  function finish() {
    view.removeEventListener("pointermove", move, true);
    view.removeEventListener("pointerup", up, true);
    view.removeEventListener("pointercancel", cancel, true);
  }

  function moved(next: PointerEvent) {
    return Math.hypot(next.clientX - origin.x, next.clientY - origin.y) > DRAG_SLOP;
  }

  function move(next: PointerEvent) {
    if (next.pointerId !== pointerId) return;

    if (moved(next)) finish();
  }

  function up(next: PointerEvent) {
    if (next.pointerId !== pointerId) return;
    finish();

    if (!moved(next)) select(shift);
  }

  function cancel(next: PointerEvent) {
    if (next.pointerId !== pointerId) return;
    finish();
  }

  view.addEventListener("pointermove", move, true);
  view.addEventListener("pointerup", up, true);
  view.addEventListener("pointercancel", cancel, true);

  return finish;
}

function NoteBody({
  item,
  sendOps,
  focusNote,
  noteFocused,
}: {
  item: CanvasNote;
  sendOps: SendOps;
  focusNote: string | undefined;
  noteFocused: (id: string) => boolean;
}) {
  const t = useMessages().canvas;
  const itemId = usePlanning()!.item.id;
  const [draft, setDraft] = useState<string>();

  const pending = useRef<
    | {
        before: CanvasNote;
        text: string;
        save: SendOps;
        state: "editing" | "saving" | "refused" | "conflict";
      }
    | undefined
  >(undefined);

  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const input = useRef<HTMLTextAreaElement>(null);

  const fontSize = useViewportStore((s) =>
    readableFontSize(s.transform[2], NOTE_FONT, NOTE_MIN_SCREEN_FONT),
  );

  const scaled = fontSize > NOTE_FONT;

  useEffect(() => {
    if (focusNote !== item.id) return;
    const element = input.current;

    if (element === null || !noteFocused(item.id)) return;

    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, [focusNote, item.id, noteFocused]);

  const flush = useCallback(() => {
    clearTimeout(debounce.current);
    const sent = pending.current;

    if (!sent || sent.state === "saving" || sent.state === "conflict") return;
    const { before, text, save } = sent;
    sent.state = "saving";

    void save([{ op: "write", id: before.id, text }], { items: [before] }).then((ok) => {
      if (pending.current !== sent) return;

      if (ok) {
        pending.current = undefined;
        setDraft(undefined);

        return;
      }

      const fresh = itemStore(itemId).data?.planning?.canvas?.items.find((n) => n.id === before.id);

      if (fresh?.kind === "note" && fresh.text === before.text) {
        sent.before = fresh;
        sent.state = "refused";
      } else sent.state = "conflict";
    });
  }, [itemId]);

  function edit(next: string) {
    setDraft(next);
    const previous = pending.current;

    const before =
      previous && previous.state !== "saving" && previous.state !== "conflict"
        ? previous.before
        : item;

    pending.current = { before, text: next, save: sendOps, state: "editing" };
    clearTimeout(debounce.current);
    debounce.current = setTimeout(flush, 500);
  }

  useEffect(
    () => () => {
      if (pending.current?.state === "editing") flush();
    },
    [flush],
  );

  return (
    <div
      style={scaled ? { "--note-font": `${fontSize}px` } : undefined}
      className={cn(
        "flex min-h-0 flex-1 p-2",
        scaled && "[&_textarea]:text-(length:--note-font) [&_textarea]:leading-snug",
      )}
    >
      <Textarea
        ref={input}
        value={draft ?? item.text}
        aria-label={t.note}
        placeholder={t.noteHint}
        rows={1}
        maxLength={4000}
        onChange={(event) => edit(event.target.value)}
        onBlur={flush}
        className="field-sizing-fixed min-h-0 flex-1"
      />
    </div>
  );
}

function ReferenceBody({
  item,
  reference,
  dir,
}: {
  item: CanvasReference;
  reference: Reference | undefined;
  dir: string;
}) {
  const name = reference?.name ?? item.path.split("/").at(-1) ?? item.path;

  if (reference?.kind === "image")
    return (
      <img
        src={fileUrl(`${dir}/${item.path}`, reference.mtime)}
        alt={name}
        className="size-full min-h-0 rounded-2xl bg-muted object-cover"
      />
    );

  return (
    <div className="flex size-full items-center justify-center rounded-2xl bg-muted px-3 text-center text-sm break-words text-muted-foreground">
      {name}
    </div>
  );
}

function freeLabel(item: CanvasFreeItem, t: ReturnType<typeof useMessages>["canvas"]) {
  switch (item.kind) {
    case "note":
      return t.note;
    case "cut":
      return t.cut;
    case "reference":
      return t.reference;
  }
}

function FreeNode({ data }: NodeProps<FreeFlowNode>) {
  const t = useMessages().canvas;
  const { sendOps, references, item: detail, focusNote, noteFocused } = usePlanning()!;
  const { item, locked, canDrag, selected } = data;
  const playingCutId = usePlayingCut(detail.id);

  const playing =
    item.kind === "cut" && playingCutId !== undefined && item.shot.id === playingCutId;

  const lowZoom = useViewportStore((s) => s.transform[2] < PLAYING_CUT_LOW_ZOOM);

  const labelFont = useViewportStore((s) =>
    readableFontSize(s.transform[2], NOTE_LABEL_FONT, NOTE_LABEL_MIN_SCREEN_FONT),
  );

  const labelScaled = labelFont > NOTE_LABEL_FONT;

  const reference =
    item.kind === "reference" ? references.find((r) => r.path === item.path) : undefined;

  const stopGrip = useRef<(() => void) | undefined>(undefined);

  useEffect(() => () => stopGrip.current?.(), []);

  function select(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    const view = event.currentTarget.ownerDocument.defaultView;

    if (!view || !(event.target instanceof view.Element)) return;

    stopGrip.current?.();
    stopGrip.current = undefined;

    if (event.target.closest("textarea, input, button, a, [data-direct]")) return;

    if (event.target.closest("[data-canvas-grip]")) {
      stopGrip.current = listenGrip(view, event, data.select);

      return;
    }

    event.stopPropagation();
    data.select(event.shiftKey);
  }

  return (
    <article
      data-free
      data-playing-cut={playing ? "" : undefined}
      onPointerDown={select}
      className={cn(
        "group/free flex size-full min-h-0 flex-col overflow-hidden rounded-3xl border bg-card text-card-foreground shadow-sm",
        selected && "border-brand ring-2 ring-brand/40",
        playing && !selected && playingCutRing(lowZoom),
        playing && selected && playingCutOutline(lowZoom),
      )}
    >
      <header
        className={cn(
          "flex shrink-0 items-center gap-1 px-2 py-1 text-xs text-muted-foreground",
          item.kind === "note"
            ? cn("border-b border-border/50 bg-muted/35", canDrag && "hover:bg-muted/60")
            : !selected &&
                "pointer-events-none opacity-0 group-focus-within/free:pointer-events-auto group-focus-within/free:opacity-100 group-hover/free:pointer-events-auto group-hover/free:opacity-100",
        )}
      >
        <span
          data-canvas-grip
          title={canDrag ? t.drag : undefined}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1",
            canDrag
              ? "cursor-grab active:cursor-grabbing"
              : "cursor-default text-muted-foreground/35",
          )}
        >
          <span className="shrink-0 p-1">
            <GripVerticalIcon className="size-4" />
          </span>
          <span
            style={labelScaled ? { "--note-label-font": `${labelFont}px` } : undefined}
            className={cn(
              "truncate",
              labelScaled && "text-(length:--note-label-font) leading-tight",
            )}
          >
            {freeLabel(item, t)}
          </span>
        </span>
        <span
          className={cn(
            "flex shrink-0",
            item.kind === "note" &&
              !selected &&
              "pointer-events-none opacity-0 group-focus-within/free:pointer-events-auto group-focus-within/free:opacity-100 group-hover/free:pointer-events-auto group-hover/free:opacity-100",
          )}
        >
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={locked}
            aria-label={t.removeItem}
            title={t.removeItem}
            onClick={() => void sendOps(data.removeOps())}
          >
            <Trash2Icon />
          </Button>
        </span>
      </header>
      <div className="flex min-h-0 flex-1">
        {item.kind === "note" && (
          <NoteBody item={item} sendOps={sendOps} focusNote={focusNote} noteFocused={noteFocused} />
        )}
        {item.kind === "cut" && (
          <ReadOnlyCut
            shot={item.shot}
            playing={playing}
            className="rounded-none border-0 bg-transparent shadow-none"
          />
        )}
        {item.kind === "reference" && (
          <ReferenceBody item={item} reference={reference} dir={detail.dir} />
        )}
      </div>
    </article>
  );
}

export const freeTypes = { free: FreeNode };
