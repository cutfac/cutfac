import { PanelsTopLeftIcon, XIcon } from "lucide-react";
import { createContext, use, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

import { useMessages } from "../../i18n/index.ts";

export const CanvasSidebar = createContext<(open: boolean | undefined) => void>(() => {});

export interface CanvasDetach {
  readonly detached: boolean;
  readonly open: () => void;
  readonly dock: () => void;
}

export const CanvasDetachContext = createContext<CanvasDetach | undefined>(undefined);

export function useCanvasDetach(): CanvasDetach | undefined {
  return use(CanvasDetachContext);
}

const CanvasWindow = createContext<Window | undefined>(undefined);

export const useCanvasWindow = () => use(CanvasWindow) ?? window;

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

export function useDetachedCanvas(title: string) {
  const t = useMessages().creative;
  const [child, setChild] = useState<Window>();
  const setSidebar = use(CanvasSidebar);

  useLayoutEffect(() => {
    if (child) return;
    setSidebar(false);

    return () => setSidebar(undefined);
  }, [child, setSidebar]);

  useLayoutEffect(() => {
    if (!child) return;
    const stop = copyAppearance(child.document);
    const dock = () => setChild(undefined);
    const close = () => child.close();
    const prevent = (event: DragEvent) => event.preventDefault();
    child.addEventListener("pagehide", dock);
    child.addEventListener("dragover", prevent);
    child.addEventListener("drop", prevent);
    window.addEventListener("pagehide", close);

    return () => {
      stop();
      window.removeEventListener("pagehide", close);
      child.removeEventListener("pagehide", dock);
      child.removeEventListener("dragover", prevent);
      child.removeEventListener("drop", prevent);

      if (!child.closed) child.close();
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
    const popup = window.open("about:blank", "cutfac-story-canvas", "popup,width=1180,height=780");

    if (!popup || popup.closed) {
      toast.error(t.popupBlocked);

      return;
    }

    setChild(popup);
    popup.focus();
  }

  return { child, open, dock: () => setChild(undefined) };
}

export function CanvasExit({ close }: { close: () => void }) {
  const view = useCanvasWindow();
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
    <Button size="sm" variant="ghost" onClick={() => view.close()}>
      <PanelsTopLeftIcon />
      {t.canvasBar.dock}
    </Button>
  );
}

export function CanvasHost({
  child,
  children,
}: {
  child: Window | undefined;
  children: ReactNode;
}) {
  const canvas = <CanvasWindow value={child}>{children}</CanvasWindow>;

  if (!child) return <div className="flex min-h-0 min-w-0 flex-1 flex-col">{canvas}</div>;

  return createPortal(
    <div className="flex h-dvh min-w-0 flex-col gap-2 overflow-hidden bg-background p-3">
      {canvas}
    </div>,
    child.document.body,
  );
}
