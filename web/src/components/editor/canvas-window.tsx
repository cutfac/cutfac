import { PanelsTopLeftIcon, XIcon } from "lucide-react";
import { createContext, use, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

import { useMessages } from "../../i18n/index.ts";

export const CanvasSidebar = createContext<(open: boolean | undefined) => void>(() => {});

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
      {t.creative.dock}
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
  const home = useRef<HTMLDivElement>(null);
  // Move one portal host between documents so the flow, selection and draft stay mounted.
  const [host] = useState(() => document.createElement("div"));

  useLayoutEffect(() => {
    const parent = child?.document.body ?? home.current!;
    host.setAttribute(
      "class",
      child
        ? "flex h-dvh min-w-0 flex-col gap-2 overflow-hidden bg-background p-3"
        : "flex min-h-0 min-w-0 flex-1 flex-col",
    );
    parent.append(host);

    return () => host.remove();
  }, [child, host]);

  return (
    <div ref={home} className={child ? "hidden" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
      <CanvasWindow value={child}>{createPortal(children, host)}</CanvasWindow>
    </div>
  );
}
