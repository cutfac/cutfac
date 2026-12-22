import { AppWindowIcon, MessageSquareIcon, PanelsTopLeftIcon } from "lucide-react";
import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { InTitleBar } from "@/components/title-bar";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { useMessages } from "../../i18n/index.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { AdoptDialogHost, BoardRowAdopt } from "./adopt-flow.tsx";
import { CanvasHost, CanvasSidebar, useCanvasDetach } from "./canvas-window.tsx";
import { ChatDrawer } from "./chat-focus.tsx";
import { PinPlanningChat } from "./composer.tsx";
import { EditorDock, type EditorDockProps } from "./dock.tsx";
import { PlanningContext } from "./planning-context.ts";
import { usePlanningController, type PlanningProps } from "./planning-controller.tsx";
import { StoryProvider } from "./story-interaction.tsx";
import { StoryStage } from "./storyboard.tsx";

interface Props extends EditorDockProps {
  /** The planning page the canvas shows, in this window or its own. */
  canvas: PlanningProps | undefined;
  child: Window | undefined;
  detached: boolean;
  attention: boolean;
}

/**
 * The editor, the planning page, or both: with the canvas in its own window this window shows the
 * editor. The planning page keeps its place whether the canvas is docked or not, and the editor
 * stays outside it, so a new canvas version never remounts the player.
 */
export function ItemDock({ canvas, child, detached, attention, ...panels }: Props) {
  return (
    <>
      {(!canvas || detached) && <EditorDock {...panels} />}
      {canvas && (
        <PlanningDock
          planning={canvas}
          child={detached ? child : undefined}
          attention={attention}
          chat={panels.chat}
          references={panels.strips.references}
        />
      )}
    </>
  );
}

function PlanningProvider({ options, children }: { options: PlanningProps; children: ReactNode }) {
  const planning = usePlanningController(options);

  return (
    <PlanningContext value={planning}>
      {options.page.kind === "board" ? (
        <BoardRowAdopt planning={planning}>{children}</BoardRowAdopt>
      ) : (
        children
      )}
    </PlanningContext>
  );
}

function PlanningDock({
  planning,
  child,
  attention,
  chat,
  references,
}: {
  planning: PlanningProps;
  child: Window | undefined;
  attention: boolean;
  chat: ReactNode;
  references: ReactNode;
}) {
  const { page } = planning;
  const { creative: t, canvasBar } = useMessages();
  const detach = useCanvasDetach();
  const setSidebar = use(CanvasSidebar);
  const [pinned, setPinned] = useState(false);
  const [dismissed, dismiss] = useState<string>();
  const [tab, setTab] = useSessionField("tab");
  const [chatFocus] = useSessionField("chatFocus");
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const needsReply =
    attention || page.question || page.queued || (page.kind === "waiting" && !page.pending);

  useLayoutEffect(() => {
    if (child) return;
    setSidebar(false);

    return () => setSidebar(undefined);
  }, [child, setSidebar]);

  useEffect(() => {
    if (!needsReply) return;
    setTab("chat");
  }, [needsReply, setTab]);

  useEffect(() => {
    if (chatFocus === undefined || child) return;
    // oxlint-disable-next-line react/set-state-in-effect, react-compiler/set-state-in-effect -- a pin's "View in chat" expands the drawer
    setPinned(true);
    setTab("chat");
  }, [chatFocus, child, setTab]);

  const expanded = pinned || (needsReply && dismissed !== page.key);

  function collapse() {
    setPinned(false);
    dismiss(page.key);
    trigger.current?.focus();
  }

  const closePanel = useEffectEvent(collapse);

  useEffect(() => {
    if (!expanded || child) return;

    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        !panel.current?.contains(document.activeElement)
      )
        return;
      event.preventDefault();
      closePanel();
    };

    window.addEventListener("keydown", escape, true);

    return () => window.removeEventListener("keydown", escape, true);
  }, [expanded, child]);

  function toggle() {
    if (expanded) return collapse();
    setPinned(true);
    setTab("chat");
    requestAnimationFrame(() => panel.current?.querySelector("textarea")?.focus());
  }

  const canvas = (
    <CanvasHost child={child}>
      <StoryStage />
      <AdoptDialogHost />
    </CanvasHost>
  );

  return (
    <>
      <InTitleBar>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {child ? (
            <>
              <Button size="sm" variant="quiet" onClick={() => child.focus()} title={t.showWindow}>
                <AppWindowIcon />
                <span className="@max-7xl/title:sr-only">{t.showWindow}</span>
              </Button>
              <Button size="sm" variant="outline" onClick={detach?.dock} title={canvasBar.dock}>
                <PanelsTopLeftIcon />
                <span className="@max-7xl/title:sr-only">{canvasBar.dock}</span>
              </Button>
            </>
          ) : (
            <>
              <Button
                ref={trigger}
                variant={expanded ? "secondary" : "quiet"}
                size="sm"
                aria-expanded={expanded}
                title={t.askAgent}
                aria-controls="planning-chat"
                onClick={toggle}
              >
                <MessageSquareIcon />
                <span className="@max-2xl/title:sr-only">{t.askAgent}</span>
              </Button>
              <Button size="sm" variant="outline" onClick={detach?.open} title={t.detach}>
                <AppWindowIcon />
                <span className="@max-2xl/title:sr-only">{t.detach}</span>
              </Button>
            </>
          )}
        </div>
      </InTitleBar>
      <PlanningProvider key={page.key} options={planning}>
        <StoryProvider>
          {child ? (
            canvas
          ) : (
            <div
              className={cn(
                "@container/desk relative flex min-h-0 min-w-0 flex-1 gap-3 px-4 pt-1",
                page.kind !== "board" && page.kind !== "blank" && "pb-3",
              )}
            >
              {canvas}
              <section
                aria-label={t.askAgent}
                ref={panel}
                id="planning-chat"
                className={cn(
                  "min-h-0 min-w-0 flex-col overflow-hidden rounded-3xl border bg-background",
                  expanded ? "flex" : "hidden",
                  (page.kind === "board" || page.kind === "blank") && "mb-3",
                  "w-[clamp(19rem,30%,24rem)] shrink-0 @max-3xl/desk:absolute @max-3xl/desk:inset-y-2 @max-3xl/desk:right-3 @max-3xl/desk:z-20 @max-3xl/desk:max-w-[calc(100%-1.5rem)] @max-3xl/desk:shadow-xl",
                )}
              >
                <ChatDrawer value={expanded}>
                  {references && tab === "chat" && (
                    <div className="flex min-h-0 max-w-full shrink-0 border-b px-3 pt-2 pb-1">
                      {references}
                    </div>
                  )}
                  <PinPlanningChat value={setPinned}>{chat}</PinPlanningChat>
                </ChatDrawer>
              </section>
            </div>
          )}
        </StoryProvider>
      </PlanningProvider>
    </>
  );
}
