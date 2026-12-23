import { useNodes, useReactFlow, useViewportStore, type Rect } from "@xyflow/react";
import { Option } from "effect";
import { ArrowUpIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { DropOutline } from "@/components/item-pointer-provider";
import { InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { cn, sendOnEnter } from "@/lib/utils";

import type { AgentChoice } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { BOTTOM_TOOLBAR_CLEARANCE } from "../../lib/canvas-viewport.ts";
import { feedbackCommand } from "../../lib/feedback.ts";
import { agentLabel } from "../../lib/models.ts";
import { errorText } from "../../lib/notify.ts";
import {
  MAX_PROMPT_CHARACTERS,
  type StorySend,
  type StoryState,
  type SubmitStory,
} from "../../lib/story-machine.ts";
import { shotNumbers } from "../../lib/storyboard.ts";
import { canTryAlternativeRow } from "./alternative-row.ts";
import { ROW_HEADER, type CanvasBox } from "./canvas-board.ts";
import { figureSelection } from "./canvas-data.ts";
import type { CanvasFlowNode } from "./canvas-nodes.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import {
  clampPromptPlacement,
  figurePromptPlacement,
  panningPromptPlacement,
  type PromptRect,
} from "./figure-prompt-place.ts";
import { PendingPointers, usePendingPointerDrop } from "./pending-pointers.tsx";
import { usePlanning } from "./planning-context.ts";
import { SelectionBar } from "./selection-bar.tsx";
import { useStoryInteraction } from "./story-interaction.tsx";

const GAP = 8;

function FloatingPrompt({
  bounds,
  wide,
  selectionKey,
  panKey,
  still,
  onReveal,
  bar,
  boxes,
  items,
  children,
}: {
  bounds: Rect;
  wide: boolean;
  selectionKey: string | undefined;
  panKey?: number | undefined;
  still: boolean;
  onReveal?: (() => void) | undefined;
  bar: ReactNode;
  boxes: readonly CanvasBox[];
  items: readonly string[];
  children: ReactNode;
}) {
  const view = useCanvasWindow();
  const flow = useReactFlow<CanvasFlowNode>();
  const nodes = useNodes<CanvasFlowNode>();

  const {
    width,
    height,
    transform: [x, y, zoom],
  } = useViewportStore();

  const barBox = useRef<HTMLDivElement>(null);
  const promptBox = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ barWidth: 0, barHeight: 32, promptHeight: 48 });

  useLayoutEffect(() => {
    const toolbar = barBox.current;
    const prompt = promptBox.current;

    if (!toolbar || !prompt) return;

    const measure = () => {
      const { width: barWidth, height: barHeight } = toolbar.getBoundingClientRect();
      setSize({ barWidth, barHeight, promptHeight: prompt.offsetHeight });
    };

    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(toolbar);
    observer.observe(prompt);

    return () => observer.disconnect();
  }, []);

  const promptWidth = Math.max(0, Math.min(wide ? 552 : 416, width - GAP * 2));
  const left = Math.max(GAP, Math.min(x + bounds.x * zoom, width - promptWidth - GAP));
  const selectedIds = new Set(items);
  const occluders: PromptRect[] = [];

  const addRect = (bx: number, by: number, bw: number, bh: number) => {
    const rectLeft = x + bx * zoom;
    const rectTop = y + by * zoom;

    occluders.push({
      left: rectLeft,
      top: rectTop,
      right: rectLeft + bw * zoom,
      bottom: rectTop + bh * zoom,
    });
  };

  for (const box of boxes) {
    if (selectedIds.has(box.id)) continue;

    if ("figure" in box || box.kind !== "row") addRect(box.x, box.y, box.width, box.height);
  }

  const nodeRect = (id: string) => {
    const internal = flow.getInternalNode(id);

    if (!internal) return undefined;

    const { x: nodeX, y: nodeY } = internal.internals.positionAbsolute;

    return {
      x: nodeX,
      y: nodeY,
      width: internal.measured.width ?? internal.width ?? 0,
      height: internal.measured.height ?? internal.height ?? 0,
    };
  };

  for (const node of nodes) {
    if (node.hidden) continue;

    if (node.type === "shot") {
      if (node.data.active) continue;

      const rect = nodeRect(node.id);

      if (rect) addRect(rect.x, rect.y, rect.width, rect.height);

      continue;
    }

    if (node.type !== "row" || node.data.selected) continue;

    const rect = nodeRect(node.id);

    if (!rect) continue;

    addRect(rect.x, rect.y, rect.width, node.data.kind === "inactive" ? rect.height : ROW_HEADER);
  }

  const above = {
    x: (left - x) / zoom,
    y: bounds.y - (GAP + size.barHeight) / zoom,
    width: size.barWidth / zoom,
    height: size.barHeight / zoom,
  };

  const clearance = 4 / zoom;

  const aboveBlocked =
    boxes.some(
      (box) =>
        "figure" in box &&
        !selectedIds.has(box.id) &&
        flow.isNodeIntersecting(
          {
            x: box.x - clearance,
            y: box.y - clearance,
            width: box.width + clearance * 2,
            height: box.height + clearance * 2,
          },
          above,
        ),
    ) ||
    nodes.some((node) => {
      if (node.hidden || (node.type === "shot" ? node.data.active : node.data.selected))
        return false;

      return flow.isNodeIntersecting(node, above);
    });

  const space = {
    selectionTop: y + bounds.y * zoom,
    selectionBottom: y + (bounds.y + bounds.height) * zoom,
    paneHeight: height,
    bottomInset: BOTTOM_TOOLBAR_CLEARANCE,
    gap: GAP,
    barHeight: size.barHeight,
    promptHeight: size.promptHeight,
    aboveBlocked,
    left,
    barWidth: size.barWidth,
    promptWidth,
    occluders,
  };

  const panning = still ? undefined : panningPromptPlacement(space);
  const raw = panning ?? figurePromptPlacement(space);
  const { barTop, promptTop, maxPromptHeight, compact } = clampPromptPlacement(raw, space);
  const panBy = panning?.panBy ?? 0;
  const isCompact = height > 0 && compact;

  const reveal = useEffectEvent(() => {
    onReveal?.();

    if (!panBy) return;

    const duration = view.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200;
    void flow.setViewport({ x, y: y - panBy, zoom }, { duration });
  });

  const measured = flow.viewportInitialized && height > 0 && bounds.height > 0 && size.barWidth > 0;

  useEffect(() => {
    if (!measured || selectionKey === undefined || still || panKey === undefined) return;

    // useStoryViewport may fit the selected cuts on the first frame.
    let frame = view.requestAnimationFrame(() => {
      frame = view.requestAnimationFrame(() => reveal());
    });

    return () => view.cancelAnimationFrame(frame);
  }, [selectionKey, panKey, measured, still, view]);

  return (
    <div
      data-story-prompt=""
      className={cn(
        "pointer-events-none absolute left-(--left) z-10 w-(--width)",
        isCompact ? "top-0 flex max-h-(--max-height) flex-col gap-2" : "inset-y-0",
        isCompact && (maxPromptHeight > 0 ? "overflow-y-auto" : "overflow-hidden"),
      )}
      style={{
        "--left": `${left}px`,
        "--width": `${promptWidth}px`,
        "--max-height": `${maxPromptHeight}px`,
      }}
    >
      <div
        ref={barBox}
        className={cn(
          "w-fit max-w-full",
          isCompact ? "pointer-events-auto shrink-0" : "pointer-events-auto absolute top-(--top)",
        )}
        style={isCompact ? undefined : { "--top": `${barTop}px` }}
      >
        {bar}
      </div>
      <div
        ref={promptBox}
        className={cn(
          "pointer-events-auto w-full",
          isCompact && "shrink-0",
          !isCompact && "absolute top-(--top)",
          !isCompact && height > 0 && "max-h-(--max-height) overflow-y-auto",
        )}
        style={
          isCompact
            ? undefined
            : { "--top": `${promptTop}px`, "--max-height": `${maxPromptHeight}px` }
        }
      >
        {children}
      </div>
    </div>
  );
}

export function StoryPrompt({
  state,
  dispatch,
  submit,
  attachments,
  bounds,
  agent,
  blocked,
  boxes = [],
}: {
  state: StoryState;
  dispatch: StorySend;
  submit: SubmitStory;
  attachments: readonly string[];
  bounds: Rect;
  agent: AgentChoice;
  blocked: boolean;
  boxes?: readonly CanvasBox[];
}) {
  const t = useMessages();
  const view = useCanvasWindow();
  const input = useRef<HTMLTextAreaElement>(null);
  const { page, canvas, item } = usePlanning()!;
  const interaction = useStoryInteraction();
  const navigation = interaction?.navigation;
  const consumeNavigation = interaction?.consumeNavigation;
  const { selection, items, text, error, ends, draftKey, cuts } = state.context;
  const sending = state.matches("submitting");
  const target = usePendingPointerDrop(item.id, !blocked && !sending);
  const figures = figureSelection(canvas, selection, items);

  const panNav =
    !figures &&
    navigation?.kind === "jump" &&
    navigation.selection === selection &&
    !navigation.panned
      ? navigation
      : undefined;

  useEffect(() => {
    if ((selection === undefined && items.length === 0) || sending) return;

    if (figures) {
      const element = input.current;

      // Keys go to the selected figures until the prompt is clicked.
      if (element !== null && element.ownerDocument.activeElement === element) element.blur();

      return;
    }

    const frame = view.requestAnimationFrame(() => {
      const element = input.current;

      if (element === null) return;
      element.focus({ preventScroll: true });
      element.setSelectionRange(element.value.length, element.value.length);
    });

    return () => view.cancelAnimationFrame(frame);
  }, [selection, items, sending, figures, view]);

  if (!selection && !items.length && !cuts.length) return null;

  const color = selection?.styleFrames === true;
  const variations = selection?.variants;
  const labeled = (color || variations !== undefined) && agent !== "queue";

  const ready =
    !blocked &&
    !sending &&
    (color || variations !== undefined || !!text.trim()) &&
    Option.isNone(feedbackCommand(text));

  function send() {
    if (ready) dispatch({ type: "submit", send: submit });
  }

  const placeholder =
    variations !== undefined
      ? t.story.variantsAsk(variations)
      : color
        ? t.story.colorAsk
        : selection && !items.length
          ? t.canvasSelect.ask(shotNumbers(selection.selected), selection.selected.length > 1)
          : t.story.ask;

  const colorLabel =
    text.trim() &&
    page.kind === "board" &&
    selection?.selected.every((n) => page.plan.shots[n - 1]?.frame)
      ? t.story.colorRevise
      : t.story.colorSend;

  const sendLabel =
    agent === "queue"
      ? t.composer.queue
      : variations !== undefined
        ? t.story.variantsSend(variations)
        : color
          ? colorLabel
          : t.story.send;

  const bar = <SelectionBar state={state} dispatch={dispatch} blocked={blocked} />;

  const form = (selection || items.length > 0) && (
    <div
      {...target.props}
      data-drag={target.drag}
      className="relative rounded-5xl bg-popover shadow-md ring-1 ring-foreground/10"
    >
      <PendingPointers />
      {!!attachments.length && (
        <p className="truncate px-3.5 pt-0.5 text-xs text-muted-foreground first:pt-2">
          {attachments.map((path) => path.split("/").at(-1)).join(" · ")}
        </p>
      )}
      <div className="flex min-h-12 items-center gap-2 py-1.5 pr-2 pl-1">
        <div className="relative flex min-w-0 flex-1 items-center">
          <InputGroupTextarea
            ref={input}
            name="prompt"
            maxLength={MAX_PROMPT_CHARACTERS}
            rows={1}
            className="max-h-[calc(4lh+1rem)] min-w-0"
            aria-label={placeholder}
            title={text ? undefined : placeholder}
            value={text}
            readOnly={sending}
            onChange={(e) => dispatch({ type: "write", text: e.target.value })}
            onKeyDown={sendOnEnter({
              onEnter: send,
              onEscape: (event) => {
                event.preventDefault();
                dispatch({ type: "cancel" });
              },
            })}
          />
          {!text && (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-2.5 truncate text-base text-muted-foreground md:text-sm"
            >
              {placeholder}
            </span>
          )}
        </div>
        <span
          className="max-w-1/4 truncate text-xs text-muted-foreground"
          title={agent === "queue" ? t.story.copyMode : undefined}
        >
          {agent === "queue" ? t.composer.queue : agentLabel(agent)}
        </span>
        <InputGroupButton
          variant="default"
          size={labeled ? "sm" : "icon-sm"}
          aria-label={sendLabel}
          title={sendLabel}
          disabled={!ready}
          onClick={send}
        >
          {labeled && sendLabel}
          {sending ? <Spinner /> : <ArrowUpIcon />}
        </InputGroupButton>
      </div>
      {error !== undefined && (
        <p
          role="alert"
          className="overflow-x-auto px-3.5 pb-2 text-xs whitespace-nowrap text-destructive select-text"
        >
          {errorText(error)}
        </p>
      )}
      <DropOutline drag={target.drag} label={t.pointers.attach} />
    </div>
  );

  if (ends.length) {
    return (
      <div className="flex min-w-0 shrink-0 flex-col gap-2">
        {bar}
        {form}
      </div>
    );
  }

  return (
    <FloatingPrompt
      wide={canTryAlternativeRow({ page, selection, items, ends })}
      bounds={bounds}
      selectionKey={draftKey}
      panKey={panNav?.id}
      still={panNav === undefined}
      onReveal={panNav ? () => consumeNavigation?.(panNav.id, "panned") : undefined}
      bar={bar}
      boxes={boxes}
      items={items}
    >
      {form}
    </FloatingPrompt>
  );
}
