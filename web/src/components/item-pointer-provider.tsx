import { Option } from "effect";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type ComponentProps,
  type DragEvent as ReactDragEvent,
  type ReactNode,
} from "react";
import { toast } from "sonner";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import { videoId } from "../../../src/core/sceneSchema.ts";
import { api, MAX_ITEM_POINTERS, type ItemPointer, type ItemSummary, type Status } from "../api.ts";
import { href, useLive, type Live } from "../hooks.ts";
import { messages, useMessages } from "../i18n/index.ts";
import { pointerTarget, trackPointerDrag } from "../lib/drop-guard.ts";
import { pointerKey, wholeVersion, type PointerInput } from "../lib/item-pointer.ts";
import { LiveState } from "../lib/live.ts";
import { clearHeldPointers } from "../lib/newVideo.ts";
import { carriesPointer, readPointerDrag, writePointerDrag } from "../lib/pointer-drag.ts";
import { releaseFrame } from "../lib/pointer-frames.ts";
import { clearHandedPointers, handPointer } from "../lib/pointer-handoff.ts";
import { cn } from "../lib/utils.ts";

interface Catalog {
  live: Live<ReadonlyArray<ItemSummary>>;
  byId: ReadonlyMap<string, ItemSummary>;
}

const Items = createContext<Catalog | null>(null);

interface DragOrigin {
  source: string;
  tab: boolean;
}

const Session = createContext<{
  id: string;
  start: (origin: DragOrigin, from: Document) => void;
  finish: () => void;
  registerWindow: (view: Window) => () => void;
} | null>(null);

const Origin = createContext<DragOrigin | null>(null);

const Hover = createContext<string | null>(null);

function DragTracker({ children }: { children: ReactNode }) {
  const [hover, setHover] = useState<{ view: Window; target: string } | null>(null);
  const [origin, setOrigin] = useState<DragOrigin | null>(null);

  const [session] = useState(() => {
    let pending: ReturnType<typeof setTimeout> | undefined;
    const views = new Set<Document>();
    let active: AbortController | undefined;
    let from: Document | undefined;

    function trackEnd(doc: Document) {
      if (!active) return;
      const options = { capture: true, signal: active.signal };
      doc.addEventListener("dragend", finish, options);
      doc.addEventListener("pointermove", finish, options);
    }

    function cancel() {
      clearTimeout(pending);
      pending = undefined;
      active?.abort();
      active = undefined;
      from = undefined;
    }

    function finish() {
      cancel();
      setHover(null);
      setOrigin(null);
    }

    function dropping(event: DragEvent) {
      if (!event.dataTransfer || !carriesPointer(event.dataTransfer)) return;

      clearTimeout(pending);
      pending = setTimeout(finish, 0);
    }

    function rejectForeign(event: DragEvent) {
      if (!active && event.dataTransfer && carriesPointer(event.dataTransfer))
        event.dataTransfer.dropEffect = "none";
    }

    return {
      id: crypto.randomUUID(),
      start(next: DragOrigin, began: Document) {
        cancel();
        active = new AbortController();
        from = began;

        for (const doc of views) trackEnd(doc);
        setHover(null);
        setOrigin(next);
      },
      registerWindow(view: Window) {
        const doc = view.document ?? document;
        views.add(doc);
        // Keep drag-only targets mounted through React's drop handler.
        doc.addEventListener("drop", dropping, true);

        const stop = trackPointerDrag((target) => {
          if (pending !== undefined || !active) return;
          setHover((prev) => {
            if (target === null) return prev?.view === view ? null : prev;

            return prev?.view === view && prev.target === target ? prev : { view, target };
          });
        }, view);

        doc.addEventListener("dragenter", rejectForeign, true);
        doc.addEventListener("dragover", rejectForeign, true);
        trackEnd(doc);

        return () => {
          views.delete(doc);
          stop();
          doc.removeEventListener("drop", dropping, true);
          doc.removeEventListener("dragenter", rejectForeign, true);
          doc.removeEventListener("dragover", rejectForeign, true);
          doc.removeEventListener("dragend", finish, true);
          doc.removeEventListener("pointermove", finish, true);

          // The window a drag came from can go away mid-drag, as docking the canvas does, and
          // then nothing is left to end it. A window that only receives takes its hover with it.
          if (from === doc) finish();
          else setHover((prev) => (prev?.view === view ? null : prev));
        };
      },
      finish,
      cancel,
    };
  });

  useEffect(() => {
    const stop = session.registerWindow(window);

    return () => {
      stop();
      session.cancel();
    };
  }, [session]);

  useEffect(
    () => () => {
      clearHeldPointers();

      for (const pointer of clearHandedPointers()) if (pointer.part) releaseFrame(pointer.part.key);
    },
    [],
  );

  return (
    <Session value={session}>
      <Origin value={origin}>
        <Hover value={hover?.target ?? null}>{children}</Hover>
      </Origin>
    </Session>
  );
}

export function usePointerDragWindow(view: Window | undefined) {
  const session = useContext(Session);
  useEffect(() => {
    if (view && view !== window) return session?.registerWindow(view);
  }, [view, session]);
}

export function ItemPointerProvider(props: { children: ReactNode }): ReactNode {
  const live = useLive("items", api.items);
  const { data } = live;

  const byId = useMemo(() => new Map(data?.map((item) => [item.id, item])), [data]);

  return (
    <Items value={{ live, byId }}>
      <DragTracker>{props.children}</DragTracker>
    </Items>
  );
}

export function usePointerItems() {
  const catalog = useContext(Items);

  if (!catalog) throw new Error("Missing ItemPointerProvider");

  return catalog.live;
}

export function usePointerDrag(origin?: "tab") {
  const session = useContext(Session);

  return (event: ReactDragEvent, pointer: ItemPointer) => {
    if (session === null) event.preventDefault();
    else {
      writePointerDrag(event.dataTransfer, session.id, pointer);

      if (!event.defaultPrevented)
        session.start(
          { source: videoId(pointer.item.id), tab: origin === "tab" },
          event.currentTarget.ownerDocument,
        );
    }
  };
}

export interface PointerLabel {
  readonly title: string;
  readonly status: Option.Option<Status>;
  readonly state: "available" | "missing" | "replaced" | "loading";
}

export function usePointerLabels(): (pointer: ItemPointer, seen?: string) => PointerLabel {
  const catalog = useContext(Items);
  const loaded = catalog && LiveState.$is("Loaded")(catalog.live.state);

  return ({ item: { id, created } }, seen) => {
    const source = catalog?.byId.get(id);
    const title = seen ?? id;

    if (!source) return { title, status: Option.none(), state: loaded ? "missing" : "loading" };

    if (created !== undefined && created !== source.created)
      return { title, status: Option.none(), state: loaded ? "replaced" : "loading" };

    return { title: source.title, status: Option.some(source.status), state: "available" };
  };
}

export function usePointerDrop(onDrop: ((pointer: ItemPointer) => void) | undefined) {
  const session = useContext(Session);
  const hover = useContext(Hover);
  const id = useId();
  const enabled = session !== null && onDrop !== undefined;

  function capture(event: ReactDragEvent) {
    if (!carriesPointer(event.dataTransfer)) return;

    const target = pointerTarget(event.nativeEvent);

    if (target && target !== id) return;

    event.preventDefault();
    event.stopPropagation();

    if (enabled && target === id) {
      const pointer = readPointerDrag(event.dataTransfer, session.id);

      try {
        if (Option.isSome(pointer)) onDrop(pointer.value);
      } finally {
        session.finish();
      }
    }
  }

  return {
    props: { "data-pointer-target": enabled ? id : undefined, onDropCapture: capture },
    drag: enabled && hover !== null ? (hover === id ? "over" : "near") : undefined,
  } as const;
}

function refuse(pointer: ItemPointer, message: string) {
  if (pointer.part) releaseFrame(pointer.part.key);
  toast(message, { duration: 1800 });
}

function refuseSelf(pointer: ItemPointer) {
  const t = messages().pointers;
  refuse(
    pointer,
    !pointer.part ? t.self : wholeVersion(pointer.part) ? t.selfVersion : t.selfSelection,
  );
}

/**
 * The same video, however its name is spelled: macOS hands the same Korean folder back composed
 * (NFC) on one route and decomposed (NFD) on another. Letters still have to match, since a
 * case-sensitive disk keeps `Intro` and `intro` apart.
 */
const sameVideo = (a: string, b: string) => a === b || a.normalize() === b.normalize();

/**
 * The same attachment twice. Parts carry their own key, so only whole videos are matched by name,
 * and two videos known to have been made at different times stay two videos.
 */
function sameAttachment(a: ItemPointer, b: ItemPointer) {
  if (pointerKey(a) === pointerKey(b)) return true;

  if (a.part !== undefined || b.part !== undefined) return false;
  const { created: first } = a.item;
  const { created: second } = b.item;

  return (
    sameVideo(a.item.id, b.item.id) &&
    (first === undefined || second === undefined || first === second)
  );
}

export function attachPointer(input: PointerInput, pointer: ItemPointer) {
  const t = messages().pointers;

  if (input.ownerId !== undefined && sameVideo(videoId(input.ownerId), videoId(pointer.item.id)))
    return refuseSelf(pointer);

  if (input.pointers.some((entry) => sameAttachment(entry, pointer))) return;

  if (input.pointers.length >= MAX_ITEM_POINTERS)
    return refuse(pointer, t.limit(MAX_ITEM_POINTERS));

  input.onAdd(pointer);
}

export function attachAndOpen(id: string, pointer: ItemPointer) {
  const destination = videoId(id);

  if (sameVideo(videoId(pointer.item.id), destination)) {
    refuseSelf(pointer);

    return false;
  }

  handPointer(destination, pointer);
  location.hash = href("item", destination);

  return true;
}

export function VideoPointerTarget({
  item,
  tab,
  radius,
  onNavigate,
  children,
  className,
  ...props
}: ComponentProps<"div"> & {
  item: ItemSummary | undefined;
  tab?: boolean;
  radius: "rounded-xl" | "rounded-2xl";
  onNavigate?: () => void;
}) {
  const t = useMessages();
  const origin = useContext(Origin);

  const target = usePointerDrop(
    !item || (tab && origin?.tab)
      ? undefined
      : (pointer) => {
          if (attachAndOpen(item.id, pointer)) onNavigate?.();
        },
  );

  const drag =
    item && origin && !sameVideo(origin.source, videoId(item.id)) ? target.drag : undefined;

  return (
    <div
      {...props}
      {...target.props}
      className={cn("relative", radius, className)}
      data-drag={drag}
    >
      {children}
      {drag && item && (
        <div
          className={cn(
            "pointer-events-none absolute inset-0 border-2",
            radius,
            drag === "over" ? "border-primary bg-primary/15" : "border-dashed border-primary/50",
          )}
        >
          {drag === "over" && (
            <Tooltip open disableHoverablePopup>
              <TooltipTrigger render={<div className="absolute inset-0" />} />
              <TooltipContent side="bottom" align="start">
                {t.pointers.drop(item.title)}
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      )}
    </div>
  );
}

export function DropOutline({
  drag,
  label,
  pointer = false,
}: {
  drag: "over" | "near" | undefined;
  label: string;
  pointer?: boolean;
}) {
  if (!drag) return null;

  return (
    <div
      aria-hidden="true"
      data-slot="dropzone-overlay"
      className={cn(
        "pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-xl border-2 p-2",
        drag === "over"
          ? "border-primary bg-primary/15"
          : "border-dashed border-primary/50 bg-background/70",
        pointer && "items-start in-[li]:items-center",
      )}
    >
      <span
        className={cn(
          "max-w-full truncate rounded-full bg-background px-3 py-1 text-xs font-medium shadow-sm ring-1 ring-foreground/10",
          drag === "over" ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {label}
      </span>
    </div>
  );
}

export function PointerDropTarget(props: {
  label: string;
  onPointerDrop: (pointer: ItemPointer) => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}): ReactNode {
  const { className, children, disabled, onPointerDrop, label } = props;
  const target = usePointerDrop(disabled ? undefined : onPointerDrop);

  return (
    <div
      className={cn(
        "relative [&:has([data-pointer-target])>[data-slot=dropzone-overlay]]:bg-transparent [&:has([data-pointer-target][data-drag=over])>[data-slot=dropzone-overlay]>span]:hidden",
        className,
      )}
      {...target.props}
      data-drag={target.drag}
    >
      {children}
      <DropOutline drag={target.drag} label={label} pointer />
    </div>
  );
}
