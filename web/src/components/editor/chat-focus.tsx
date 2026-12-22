import { createContext, use, useEffect } from "react";

import { useMessageScroller } from "@/components/ui/message-scroller";

import type { EditorSession } from "../../lib/editor-session.ts";
import { useSessionField } from "../../lib/editor-session.ts";

let focusNonce = 0;

/** Whether the planning drawer shows the chat; outside it the chat is always shown. */
export const ChatDrawer = createContext(true);

/** Show a request in the chat, and bring the main window forward from a detached canvas. */
export function focusChatRequest(
  session: EditorSession,
  feedbackId: string,
  detached: boolean,
): void {
  session.set("history", false);
  session.set("previewId", undefined);
  session.set("tab", "chat");
  session.set("chatFocus", { id: feedbackId, nonce: ++focusNonce });

  if (detached) window.focus();
}

/** Records a request's element in the chat, so a focus request can wait until it is measurable. */
export function chatTarget(map: Map<string, Element>, id: string, node: Element | null): void {
  if (node === null) map.delete(id);
  else map.set(id, node);
}

function measurable(element: Element): boolean {
  if (!element.isConnected) return false;
  const rect = element.getBoundingClientRect();

  return rect.width > 0 && rect.height > 0;
}

/** Scrolls the chat to the request a pin asked for, once its message is visible and measurable. */
export function FocusChatRequest({ targets }: { targets: Map<string, Element> }) {
  const [focus, setFocus] = useSessionField("chatFocus");
  const { scrollToMessage } = useMessageScroller();
  const drawer = use(ChatDrawer);
  const [tab] = useSessionField("tab");
  const [history] = useSessionField("history");

  useEffect(() => {
    if (focus === undefined || !drawer || tab !== "chat" || history) return;
    const target = targets.get(focus.id);

    if (target === undefined) return;
    let frame: number | undefined;
    let observer: ResizeObserver | undefined;

    const stop = () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
        frame = undefined;
      }

      observer?.disconnect();
      observer = undefined;
    };

    const attempt = () => {
      if (!measurable(target)) return false;

      if (!scrollToMessage(focus.id, { align: "start", behavior: "smooth" })) return false;

      stop();
      setFocus(undefined);

      return true;
    };

    if (attempt()) return stop;
    observer = new ResizeObserver(() => void attempt());
    observer.observe(target);
    frame = requestAnimationFrame(() => {
      frame = undefined;
      attempt();
    });

    return stop;
  }, [focus, scrollToMessage, setFocus, drawer, tab, history, targets]);

  return null;
}
