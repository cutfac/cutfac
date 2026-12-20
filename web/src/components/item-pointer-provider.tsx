import { Option } from "effect";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";

import { api, type ItemPointer, type ItemSummary, type Status } from "../api.ts";
import { useLive, type Live } from "../hooks.ts";
import { pointerTarget, trackPointerDrag } from "../lib/drop-guard.ts";
import { LiveState } from "../lib/live.ts";
import { clearHeldPointers } from "../lib/newVideo.ts";
import { carriesPointer, readPointerDrag, writePointerDrag } from "../lib/pointer-drag.ts";
import { cn } from "../lib/utils.ts";

interface Catalog {
  live: Live<ReadonlyArray<ItemSummary>>;
  byId: ReadonlyMap<string, ItemSummary>;
}

const Items = createContext<Catalog | null>(null);

const Session = createContext<string | null>(null);

const Hover = createContext<string | null>(null);

function DragTracker({ children }: { children: ReactNode }) {
  const [hover, setHover] = useState<string | null>(null);

  useEffect(() => trackPointerDrag(setHover), []);
  useEffect(() => clearHeldPointers, []);

  return <Hover value={hover}>{children}</Hover>;
}

export function ItemPointerProvider(props: { children: ReactNode }): ReactNode {
  const live = useLive("items", api.items);
  const [session] = useState(() => crypto.randomUUID());
  const { data } = live;

  const byId = useMemo(() => new Map(data?.map((item) => [item.id, item])), [data]);

  return (
    <Items value={{ live, byId }}>
      <Session value={session}>
        <DragTracker>{props.children}</DragTracker>
      </Session>
    </Items>
  );
}

export function usePointerItems() {
  const catalog = useContext(Items);

  if (!catalog) throw new Error("Missing ItemPointerProvider");

  return catalog.live;
}

export function usePointerDrag() {
  const session = useContext(Session);

  return (event: DragEvent, pointer: ItemPointer) => {
    if (session === null) event.preventDefault();
    else writePointerDrag(event.dataTransfer, session, pointer);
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

  function capture(event: DragEvent) {
    if (!carriesPointer(event.dataTransfer)) return;

    const target = pointerTarget(event.nativeEvent);

    if (target && target !== id) return;

    event.preventDefault();
    event.stopPropagation();

    if (enabled && target === id) {
      const pointer = readPointerDrag(event.dataTransfer, session);

      if (Option.isSome(pointer)) onDrop(pointer.value);
    }
  }

  return {
    props: { "data-pointer-target": enabled ? id : undefined, onDropCapture: capture },
    drag: enabled && hover !== null ? (hover === id ? "over" : "near") : undefined,
  } as const;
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
