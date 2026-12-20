import { useViewportStore, type Rect } from "@xyflow/react";
import { Option } from "effect";
import { ArrowUpIcon, PaletteIcon, ScanIcon, XIcon } from "lucide-react";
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
import { adoptableCuts, runningAdopt } from "../../lib/adopt.ts";
import { feedbackCommand } from "../../lib/feedback.ts";
import { agentLabel } from "../../lib/models.ts";
import { errorText } from "../../lib/notify.ts";
import {
  MAX_PROMPT_CHARACTERS,
  type StorySend,
  type StoryState,
  type SubmitStory,
} from "../../lib/story-machine.ts";
import { shotNumbers, type StoryTarget } from "../../lib/storyboard.ts";
import { requestAdopt, trimPromptAdopt, useAdoptFlow, useBoardFilm } from "./adopt-flow.tsx";
import { selectionChip, selectionCounts, selectionItems } from "./canvas-data.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { PendingPointers } from "./pending-pointers.tsx";
import { usePlanning } from "./planning-context.ts";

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
  const { selection, items, text, error } = state.context;
  const { page, canvas, item } = usePlanning()!;
  const film = useBoardFilm();
  const flow = useAdoptFlow(item.id);
  const present = selection !== undefined || items.length > 0;
  const color = selection?.styleFrames === true;
  const shots = page.kind === "board" ? page.plan.shots : [];

  const adoptCuts =
    page.kind === "board" && page.version !== undefined
      ? Option.getOrUndefined(adoptableCuts(page.plan.shots, selection, film))
      : undefined;

  const adoptKey =
    page.kind === "board" && adoptCuts !== undefined
      ? JSON.stringify(["prompt", adoptCuts, page.plan])
      : undefined;

  const adoptLoading = flow?.source === "prompt" && flow.key === adoptKey && flow.loading;

  const running =
    page.kind === "board" && page.version !== undefined
      ? Option.getOrUndefined(runningAdopt(item.doc.feedback, page.version.id))
      : undefined;

  const runningNumbers =
    running === undefined || page.kind !== "board"
      ? []
      : page.plan.shots.flatMap((shot, index) =>
          shot.id !== undefined && running.shots.includes(shot.id) ? [index + 1] : [],
        );

  useEffect(() => {
    trimPromptAdopt(item.id, adoptKey);
  }, [item.id, adoptKey]);

  const chip =
    items.length > 0 && page.kind === "board"
      ? selectionChip(
          selectionCounts(
            selectionItems(canvas, page.book, page.key, shots.length),
            items,
            selection?.selected.length ?? 0,
          ),
          t.canvas.selection,
        )
      : selection
        ? t.story.selection(shotNumbers(selection.selected))
        : "";

  const missing = shots.flatMap((s, i) => (s.frame ? [] : [i + 1]));
  const rest = missing.length > 0 && missing.length < shots.length;
  const [first, ...others] = rest ? missing : shots.map((_, i) => i + 1);

  const scope =
    first !== undefined &&
    !selection?.region &&
    !state.context.ends.length &&
    selection?.selected.length !== others.length + 1;

  const sending = state.matches("submitting");

  const {
    width,
    height,
    transform: [x, y, zoom],
  } = useViewportStore();

  const center = x + (bounds.x + bounds.width / 2) * zoom;
  const below = y + (bounds.y + bounds.height) * zoom + 10;
  const above = y + bounds.y * zoom - 10;
  const room = color ? 208 : 164;
  const flip = below > height - room && above > room;
  const offset = Math.max(0, (flip ? height - above : below) - 8);

  const ready =
    !blocked && !sending && (color || !!text.trim()) && Option.isNone(feedbackCommand(text));

  const send = () => {
    if (ready) dispatch({ type: "submit", send: submit });
  };

  const close = () => dispatch({ type: "cancel" });

  function switchTarget(target: StoryTarget) {
    dispatch({ type: "select", target, text });
  }

  function openAdopt() {
    if (
      adoptCuts === undefined ||
      adoptKey === undefined ||
      adoptLoading ||
      sending ||
      blocked ||
      running !== undefined
    )
      return;

    if (page.kind !== "board" || page.version === undefined) return;

    requestAdopt(item.id, {
      key: adoptKey,
      source: "prompt",
      base: page.version.id,
      shots: adoptCuts,
      plan: page.plan,
    });
  }

  useEffect(() => {
    if ((selection === undefined && items.length === 0) || sending) return;

    const frame = view.requestAnimationFrame(() => {
      const element = input.current;

      if (element === null) return;
      element.focus({ preventScroll: true });
      element.setSelectionRange(element.value.length, element.value.length);
    });

    return () => view.cancelAnimationFrame(frame);
  }, [selection, items, sending, view]);

  if (!present) return null;

  const layers =
    selection && shots[selection.selected[0] - 1]?.frame && selection.subjects
      ? selection.subjects.split(" ").filter(Boolean)
      : [];

  const subjects = layers.length > 1 ? t.story.layerCount(layers.length) : selection?.subjects;

  const colorLabel =
    text.trim() && selection?.selected.every((n) => shots[n - 1]?.frame)
      ? t.story.colorRevise
      : t.story.colorSend;

  const form = (
    <div className="pointer-events-auto max-h-full shrink-0 overflow-y-auto rounded-3xl bg-popover shadow-xl ring-1 ring-foreground/10">
      <InputGroup variant="floating">
        <InputGroupAddon align="block-start">
          <ScanIcon />
          <span title={selection?.subjects} className="truncate font-medium text-foreground">
            {chip}
            {selection?.region && ` · ${t.story.region} ${subjects ?? ""}`}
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
        {selection && (
          <InputGroupAddon align="block-start">
            <InputGroupButton
              variant={color ? "ghost" : "secondary"}
              aria-pressed={!color}
              disabled={sending}
              onClick={() => {
                const { styleFrames: _, ...target } = selection;
                switchTarget(target);
              }}
            >
              {t.story.notes}
            </InputGroupButton>
            <InputGroupButton
              variant={color ? "secondary" : "ghost"}
              aria-pressed={color}
              disabled={sending}
              onClick={() => switchTarget({ ...selection, styleFrames: true })}
            >
              <PaletteIcon />
              {t.story.color}
            </InputGroupButton>
            {color && scope && first !== undefined && (
              <InputGroupButton
                className="ml-auto"
                disabled={sending}
                onClick={() => switchTarget({ selected: [first, ...others], styleFrames: true })}
              >
                {rest ? t.story.colorRest(missing.length) : t.story.colorScope(shots.length)}
              </InputGroupButton>
            )}
          </InputGroupAddon>
        )}
        <PendingPointers />
        {!!attachments.length && (
          <InputGroupAddon align="block-start">
            <span className="truncate">
              {attachments.map((path) => path.split("/").at(-1)).join(" · ")}
            </span>
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          ref={input}
          maxLength={MAX_PROMPT_CHARACTERS}
          rows={1}
          className="max-h-24"
          aria-label={t.story.ask}
          placeholder={color ? t.story.colorAsk : t.story.ask}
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
          {running !== undefined ? (
            <InputGroupButton variant="secondary" size="sm" className="ml-auto" disabled>
              <Spinner />
              {t.canvas.applyingCuts(runningNumbers)}
            </InputGroupButton>
          ) : (
            adoptCuts !== undefined && (
              <InputGroupButton
                variant="secondary"
                size="sm"
                className="ml-auto"
                disabled={sending || blocked || adoptLoading}
                onClick={() => void openAdopt()}
              >
                {adoptLoading && <Spinner />}
                {t.adopt.action}
              </InputGroupButton>
            )
          )}
          <InputGroupButton
            variant="default"
            className={adoptCuts === undefined && running === undefined ? "ml-auto" : undefined}
            size={color ? "sm" : "icon-sm"}
            aria-label={agent === "queue" ? t.composer.queue : color ? colorLabel : t.story.send}
            disabled={!ready}
            onClick={send}
          >
            {color && agent !== "queue" && colorLabel}
            {sending ? <Spinner /> : <ArrowUpIcon />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {color && <p className="px-3 pb-3 text-xs text-muted-foreground">{t.story.colorHint}</p>}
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
