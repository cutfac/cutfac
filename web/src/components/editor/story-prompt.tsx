import { useViewportStore, type Rect } from "@xyflow/react";
import { Option } from "effect";
import { ArrowUpIcon, ScanIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { sendOnEnter } from "@/lib/utils";

import { type AgentChoice } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { feedbackCommand } from "../../lib/feedback.ts";
import { agentLabel } from "../../lib/models.ts";
import { errorText } from "../../lib/notify.ts";
import type { StorySend, StoryState, SubmitStory } from "../../lib/story-machine.ts";
import { shotNumbers } from "../../lib/storyboard.ts";
import { useCanvasWindow } from "./canvas-window.tsx";

export function StoryPrompt({
  state,
  dispatch,
  submit,
  attachments,
  bounds,
  agent,
  blocked,
}: {
  state: StoryState;
  dispatch: StorySend;
  submit: SubmitStory;
  attachments: readonly string[];
  bounds: Rect;
  agent: AgentChoice;
  blocked: boolean;
}) {
  const t = useMessages();
  const view = useCanvasWindow();
  const input = useRef<HTMLTextAreaElement>(null);
  const { selection, text, error } = state.context;
  const sending = state.matches("submitting");

  const {
    width,
    height,
    transform: [x, y, zoom],
  } = useViewportStore();

  const center = x + (bounds.x + bounds.width / 2) * zoom;
  const below = y + (bounds.y + bounds.height) * zoom + 10;
  const above = y + bounds.y * zoom - 10;
  const flip = below > height - 125 && above > 125;
  const offset = Math.max(0, (flip ? height - above : below) - 8);
  const ready = !blocked && !sending && !!text.trim() && Option.isNone(feedbackCommand(text));

  const send = () => {
    if (ready) dispatch({ type: "submit", send: submit });
  };

  const close = () => dispatch({ type: "cancel" });

  useEffect(() => {
    if (!selection || sending) return;
    const frame = view.requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));

    return () => view.cancelAnimationFrame(frame);
  }, [selection, sending, view]);

  if (!selection) return null;

  const form = (
    <div className="pointer-events-auto max-h-full shrink-0 overflow-y-auto rounded-3xl bg-popover shadow-xl ring-1 ring-foreground/10">
      <InputGroup variant="floating">
        <InputGroupAddon align="block-start">
          <ScanIcon />
          <span className="truncate font-medium text-foreground">
            {t.story.selection(shotNumbers(selection.selected))}
            {selection.region && ` · ${t.story.region} ${selection.subjects ?? ""}`}
          </span>
          <Button
            className="ml-auto"
            variant="ghost"
            size="icon-xs"
            aria-label={t.story.close}
            disabled={sending}
            onClick={close}
          >
            <XIcon />
          </Button>
        </InputGroupAddon>
        {!!attachments.length && (
          <InputGroupAddon align="block-start">
            <span className="truncate">
              {attachments.map((path) => path.split("/").at(-1)).join(" · ")}
            </span>
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          ref={input}
          rows={1}
          className="max-h-24"
          aria-label={t.story.ask}
          placeholder={t.story.ask}
          value={text}
          readOnly={sending}
          onChange={(e) => dispatch({ type: "write", text: e.target.value })}
          onKeyDown={sendOnEnter({
            onEnter: send,
            onEscape: (event) => {
              event.preventDefault();
              close();
            },
          })}
        />
        <InputGroupAddon align="block-end">
          <span className="text-xs">
            {agent === "queue" ? t.story.copyMode : agentLabel(agent)}
          </span>
          <InputGroupButton
            variant="default"
            className="ml-auto"
            size="icon-sm"
            aria-label={agent === "queue" ? t.composer.queue : t.story.send}
            disabled={!ready}
            onClick={send}
          >
            {sending ? <Spinner /> : <ArrowUpIcon />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {error !== undefined && (
        <p
          role="alert"
          className="max-h-16 overflow-auto px-3 pb-2 text-xs text-destructive select-text"
        >
          {errorText(error)}
        </p>
      )}
    </div>
  );

  if (state.context.ends.length) return form;

  return (
    <div
      className="pointer-events-none absolute inset-y-2 left-(--x) z-10 flex w-[min(22rem,calc(100%-1rem))] flex-col data-[above=true]:flex-col-reverse"
      data-above={flip}
      style={{
        "--x": Math.max(8, Math.min(center - 176, width - 360)) + "px",
        "--offset": offset + "px",
      }}
    >
      <div className="h-(--offset)" />
      {form}
    </div>
  );
}
