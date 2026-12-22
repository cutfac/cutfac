import { Option, Schema } from "effect";
import { GripVerticalIcon, PanelsTopLeftIcon, VideoIcon, XIcon } from "lucide-react";
import {
  createContext,
  use,
  useEffectEvent,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";

import { usePointerDrag, usePointerDragWindow } from "@/components/pointer-drag-session";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { videoId } from "../../../../src/core/sceneSchema.ts";
import { desktop } from "../../desktop.ts";
import { useMessages } from "../../i18n/index.ts";
import { routeEditCommands } from "../../lib/edit-commands.ts";
import { pointerOf } from "../../lib/item-pointer.ts";
import { readStored, writeStored } from "../../lib/storage.ts";
import { usePlanning } from "./planning-context.ts";

export const CanvasSidebar = createContext<(open: boolean | undefined) => void>(() => {});

export interface CanvasDetach {
  readonly detached: boolean;
  /** Whether the canvas has its own window now, for work that finishes after it started. */
  readonly isDetached: () => boolean;
  readonly open: () => void;
  readonly dock: () => void;
  readonly reveal: () => void;
}

export const CanvasDetachContext = createContext<CanvasDetach | undefined>(undefined);

export function useCanvasDetach(): CanvasDetach | undefined {
  return use(CanvasDetachContext);
}

const CanvasWindow = createContext<Window | undefined>(undefined);

export const useCanvasWindow = () => use(CanvasWindow) ?? window;

const BOUNDS_KEY = "cutfac.canvasWindow";

const length = Schema.Int.check(Schema.isGreaterThan(0));

const WindowBounds = Schema.Struct({ x: Schema.Int, y: Schema.Int, width: length, height: length });

const decodeBounds = Schema.decodeUnknownOption(WindowBounds);

const decodeStoredBounds = Schema.decodeUnknownOption(Schema.fromJsonString(WindowBounds));

const CANVAS_SIZE = { width: 1180, height: 780 };

const MIN_POPUP_WIDTH = 600;

interface ScreenArea {
  readonly availLeft?: number;
  readonly availTop?: number;
  readonly availWidth: number;
  readonly availHeight: number;
}

/** In a plain browser, opens the canvas beside the board window inside the screen's available area. */
function browserCanvasFeatures(): string | undefined {
  if (desktop) return undefined;

  const area: ScreenArea | undefined = window.screen;

  if (area === undefined || !(area.availWidth > 0) || !(area.availHeight > 0)) return undefined;

  const left = area.availLeft ?? 0;
  const top = area.availTop ?? 0;
  const height = Math.round(Math.min(CANVAS_SIZE.height, area.availHeight));

  const alignedTop = Math.round(
    Math.min(Math.max(window.screenY, top), Math.max(top, top + area.availHeight - height)),
  );

  const openerRight = window.screenX + window.outerWidth;
  const rightSpace = left + area.availWidth - openerRight;
  const leftSpace = window.screenX - left;

  if (rightSpace >= MIN_POPUP_WIDTH) {
    const width = Math.round(Math.min(CANVAS_SIZE.width, area.availWidth, rightSpace));

    return `popup,width=${width},height=${height},left=${Math.round(openerRight)},top=${alignedTop}`;
  }

  if (leftSpace >= MIN_POPUP_WIDTH) {
    const width = Math.round(Math.min(CANVAS_SIZE.width, area.availWidth, leftSpace));

    return `popup,width=${width},height=${height},left=${Math.round(window.screenX - width)},top=${alignedTop}`;
  }

  const width = Math.round(Math.min(CANVAS_SIZE.width, area.availWidth));

  return `popup,width=${width},height=${height},left=${Math.round(left + area.availWidth - width)},top=${alignedTop}`;
}

/** The `window.open` features for the canvas window: where it last was, else beside the board. */
function canvasWindowFeatures(stored: string | null): string {
  return Option.match(Option.flatMap(Option.fromNullishOr(stored), decodeStoredBounds), {
    onNone: () =>
      browserCanvasFeatures() ?? `popup,width=${CANVAS_SIZE.width},height=${CANVAS_SIZE.height}`,
    onSome: ({ x, y, width, height }) => `popup,width=${width},height=${height},left=${x},top=${y}`,
  });
}

function rememberBounds(child: Window) {
  const bounds = decodeBounds({
    x: child.screenX,
    y: child.screenY,
    width: child.outerWidth,
    height: child.outerHeight,
  });

  if (Option.isSome(bounds)) writeStored(BOUNDS_KEY, JSON.stringify(bounds.value));
}

function copyAppearance(target: Document) {
  const root = document.documentElement;

  const theme = () => {
    target.documentElement.className = root.className;
    target.documentElement.lang = root.lang;
    target.documentElement.dir = root.dir;
  };

  const styles = () => {
    const selector = 'style,link[rel="stylesheet"],meta[name="color-scheme"]';
    target.head.querySelectorAll(selector).forEach((node) => node.remove());

    for (const node of document.head.querySelectorAll(selector))
      target.head.append(node.cloneNode(true));
  };

  theme();
  styles();
  const themeObserver = new MutationObserver(theme);
  const styleObserver = new MutationObserver(styles);
  themeObserver.observe(root, { attributes: true });
  styleObserver.observe(document.head, { childList: true, subtree: true });

  return () => {
    themeObserver.disconnect();
    styleObserver.disconnect();
  };
}

/** The canvas's own window. `onClosed` runs only when the user closes it, not on dock or unmount. */
export function useDetachedCanvas(title: string, onClosed: () => void) {
  const t = useMessages().creative;
  const [child, setChild] = useState<Window>();
  const closedByUser = useEffectEvent(onClosed);

  useLayoutEffect(() => {
    if (!child) return;
    const stop = copyAppearance(child.document);
    const unroute = routeEditCommands(child);
    const prevent = (event: DragEvent) => event.preventDefault();

    const closed = () => {
      rememberBounds(child);
      closedByUser();
      setChild(undefined);
    };

    const leave = () => {
      rememberBounds(child);
      child.removeEventListener("pagehide", closed);
      child.close();
    };

    child.addEventListener("pagehide", closed);
    child.addEventListener("dragover", prevent);
    child.addEventListener("drop", prevent);
    window.addEventListener("pagehide", leave);

    return () => {
      stop();
      unroute();
      window.removeEventListener("pagehide", leave);
      child.removeEventListener("pagehide", closed);
      child.removeEventListener("dragover", prevent);
      child.removeEventListener("drop", prevent);

      if (child.closed) return;
      rememberBounds(child);
      child.close();
    };
  }, [child]);

  useLayoutEffect(() => {
    if (!child) return;
    const doc = child.document;
    const element = doc.head.querySelector("title") ?? doc.createElement("title");
    element.replaceChildren(title);

    if (!element.isConnected) doc.head.append(element);
  }, [child, title]);

  function open() {
    if (child) return;
    const features = canvasWindowFeatures(readStored(BOUNDS_KEY));
    const popup = window.open("about:blank", "cutfac-story-canvas", features);

    if (!popup || popup.closed) {
      toast.error(t.popupBlocked);

      return;
    }

    setChild(popup);
    popup.focus();
  }

  return { child, open, dock: () => setChild(undefined) };
}

/**
 * The video the canvas window is open on, to drag into another video's request. The main window
 * has the story strip for that, which the canvas window doesn't show.
 */
function CanvasVideoGrip({ labelClassName }: { labelClassName?: string }) {
  const t = useMessages();
  const item = usePlanning()?.item;
  const drag = usePointerDrag();

  if (item === undefined) return null;

  const title = item.doc.title || item.id;
  const whole = videoId(item.id) === item.id;
  const label = `${title} · ${t.pointers.grip}`;

  return (
    <span
      draggable={whole}
      aria-disabled={whole ? undefined : true}
      aria-label={label}
      title={whole ? label : t.kept.wholeOnly}
      onDragStart={(event) => {
        if (!whole) {
          event.preventDefault();

          return;
        }

        drag(event, pointerOf({ id: item.id, created: item.doc.created }));

        if (!event.defaultPrevented) event.dataTransfer.setDragImage?.(event.currentTarget, 14, 14);
      }}
      className={cn(
        "flex min-w-0 shrink items-center gap-1 rounded-md py-1 pr-1.5 text-xs text-muted-foreground",
        whole
          ? "cursor-grab hover:bg-muted/60 hover:text-foreground active:cursor-grabbing"
          : "opacity-50",
      )}
    >
      <GripVerticalIcon className="size-3.5 shrink-0" />
      <VideoIcon className="size-3.5 shrink-0" />
      <span className={cn("truncate", labelClassName)}>{title}</span>
    </span>
  );
}

export function CanvasExit({
  close,
  labelClassName,
}: {
  close: () => void;
  labelClassName?: string;
}) {
  const view = useCanvasWindow();
  const detach = useCanvasDetach();
  const t = useMessages();

  return view === window ? (
    <Button
      size="icon-sm"
      variant="ghost"
      title={t.story.back}
      aria-label={t.story.back}
      onClick={close}
    >
      <XIcon />
    </Button>
  ) : (
    <>
      <CanvasVideoGrip {...(labelClassName !== undefined && { labelClassName })} />
      <Button
        size="sm"
        variant="ghost"
        title={t.canvasBar.dock}
        onClick={detach?.dock ?? (() => view.close())}
      >
        <PanelsTopLeftIcon />
        <span className={labelClassName}>{t.canvasBar.dock}</span>
      </Button>
    </>
  );
}

export function CanvasHost({
  child,
  children,
}: {
  child: Window | undefined;
  children: ReactNode;
}) {
  usePointerDragWindow(child);
  const canvas = <CanvasWindow value={child}>{children}</CanvasWindow>;

  if (!child) return <div className="flex min-h-0 min-w-0 flex-1 flex-col">{canvas}</div>;

  return createPortal(
    <div className="flex h-dvh min-w-0 flex-col gap-2 overflow-hidden bg-background p-3">
      {canvas}
    </div>,
    child.document.body,
  );
}
