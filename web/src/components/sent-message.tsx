import { CopyIcon, PencilLineIcon, TextSelectIcon } from "lucide-react";
import {
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

import { useMessages } from "../i18n/index.ts";
import { copyText } from "../lib/clipboard.ts";
import { useSessionField } from "../lib/editor-session.ts";

export type ReuseMessage = RefObject<((body: string) => void) | null>;

export function useMessageDraft(reuse: ReuseMessage, input: RefObject<HTMLTextAreaElement | null>) {
  const [body, setBody] = useSessionField("message");

  useImperativeHandle(
    reuse,
    () => (text: string) => {
      setBody((draft) =>
        draft === "" || draft.endsWith("\n") ? draft + text : draft + "\n" + text,
      );

      requestAnimationFrame(() => {
        const field = input.current;

        if (!field) return;

        field.focus();
        field.setSelectionRange(field.value.length, field.value.length);
      });
    },
    [input, setBody],
  );

  return [body, setBody] as const;
}

function selectedText(element: HTMLElement | null) {
  const selection = window.getSelection();

  if (
    !element ||
    !selection ||
    selection.isCollapsed ||
    !element.contains(selection.anchorNode) ||
    !element.contains(selection.focusNode)
  )
    return "";

  return selection.toString();
}

function openMenu(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;

  event.preventDefault();
  const trigger = event.currentTarget;
  const bounds = trigger.getBoundingClientRect();

  trigger.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: bounds.left + 16,
      clientY: bounds.bottom,
    }),
  );
}

export function SentMessage({
  body,
  versions,
  reuse,
  actions,
}: {
  body: string;
  /** How many takes the request asked for, when it asked for more than one. */
  versions?: number | undefined;
  reuse?: ReuseMessage | undefined;
  actions?: ReactNode;
}) {
  const t = useMessages();
  const trigger = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState("");

  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (open) setSelection(selectedText(trigger.current));
      }}
    >
      <Bubble variant="secondary" align="end">
        <BubbleContent
          render={
            <ContextMenuTrigger
              ref={trigger}
              tabIndex={0}
              aria-haspopup="menu"
              aria-keyshortcuts="Shift+F10"
              className="select-text"
              onKeyDown={openMenu}
            />
          }
        >
          <p className="whitespace-pre-wrap">{body}</p>
        </BubbleContent>
        {versions !== undefined && versions > 1 ? (
          <span className="self-end text-xs font-medium text-muted-foreground tabular-nums">
            {t.chat.versionsRequested(versions)}
          </span>
        ) : null}
      </Bubble>
      <ContextMenuContent>
        {selection !== "" && selection !== body ? (
          <ContextMenuItem onClick={() => copyText(selection, t.chat.copied)}>
            <TextSelectIcon />
            {t.chat.copySelection}
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem onClick={() => copyText(body, t.chat.copied)}>
          <CopyIcon />
          {t.chat.copyMessage}
        </ContextMenuItem>
        {reuse ? (
          <ContextMenuItem onClick={() => reuse.current?.(body)}>
            <PencilLineIcon />
            {t.chat.reuseMessage}
          </ContextMenuItem>
        ) : null}
        {actions}
      </ContextMenuContent>
    </ContextMenu>
  );
}
