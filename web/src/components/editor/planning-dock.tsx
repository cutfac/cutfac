import { AppWindowIcon, MessageSquareIcon, PanelsTopLeftIcon, PinIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { InTitleBar } from "@/components/title-bar";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { useMessages } from "../../i18n/index.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { AdoptDialogHost } from "./adopt-flow.tsx";
import { CanvasDetachContext, CanvasHost, useDetachedCanvas } from "./canvas-window.tsx";
import { PinPlanningChat } from "./composer.tsx";
import { EditorDock, type EditorDockProps } from "./dock.tsx";
import { PlanningProvider, type PlanningProps } from "./planning-controller.tsx";
import { StoryProvider } from "./story-interaction.tsx";

interface Props extends EditorDockProps {
  planning: PlanningProps | undefined;
  attention: boolean;
}

export function ItemDock({ planning, attention, ...panels }: Props) {
  if (!planning) return <EditorDock {...panels} />;

  return <PlanningDock planning={planning} attention={attention} {...panels} />;
}

function PlanningDock({
  planning,
  attention,
  chat,
  strips,
  stage,
}: Props & { planning: PlanningProps }) {
  const { page } = planning;
  const { creative: t, canvasBar } = useMessages();
  const title = page.creative.plan?.title ?? page.creative.outline?.title ?? t.ideas;
  const { child, open, dock } = useDetachedCanvas(title);
  const [pinned, setPinned] = useState(false);
  const [dismissed, dismiss] = useState<string>();
  const [tab, setTab] = useSessionField("tab");
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const needsReply =
    attention || page.question || page.queued || (page.kind === "waiting" && !page.pending);

  useEffect(() => {
    if (!needsReply) return;
    setTab("chat");
  }, [needsReply, setTab]);

  const expanded = pinned || (needsReply && dismissed !== page.key);
  const visible = !!child || expanded;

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

  return (
    <>
      <InTitleBar>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {child ? (
            <>
              <Button size="sm" variant="quiet" onClick={() => child.focus()} title={t.showWindow}>
                <AppWindowIcon />
                <span className="@max-2xl/title:sr-only">{t.showWindow}</span>
              </Button>
              <Button size="sm" variant="outline" onClick={dock} title={canvasBar.dock}>
                <PanelsTopLeftIcon />
                <span className="@max-2xl/title:sr-only">{canvasBar.dock}</span>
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
              <Button size="sm" variant="outline" onClick={open} title={t.detach}>
                <AppWindowIcon />
                <span className="@max-2xl/title:sr-only">{t.detach}</span>
              </Button>
            </>
          )}
        </div>
      </InTitleBar>
      <PlanningProvider key={page.key} options={planning}>
        <StoryProvider>
          <div
            className={cn(
              "@container/desk relative flex min-h-0 min-w-0 flex-1 gap-3 px-4 pt-1",
              (page.kind !== "board" || child) && "pb-3",
            )}
          >
            <CanvasDetachContext value={{ detached: !!child, open, dock }}>
              <CanvasHost child={child}>
                {stage}
                <AdoptDialogHost />
              </CanvasHost>
            </CanvasDetachContext>
            <section
              aria-label={t.askAgent}
              ref={panel}
              id="planning-chat"
              className={cn(
                "min-h-0 min-w-0 flex-col overflow-hidden rounded-3xl border bg-background",
                visible ? "flex" : "hidden",
                page.kind === "board" && !child && "mb-3",
                child
                  ? "mx-auto w-full max-w-3xl"
                  : "w-[clamp(19rem,30%,24rem)] shrink-0 @max-3xl/desk:absolute @max-3xl/desk:inset-y-2 @max-3xl/desk:right-3 @max-3xl/desk:z-20 @max-3xl/desk:max-w-[calc(100%-1.5rem)] @max-3xl/desk:shadow-xl",
              )}
            >
              {child && (
                <div className="flex items-center gap-2 border-b px-4 py-3 text-sm">
                  <PinIcon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">
                    {page.kind === "ideas" && page.selected.length
                      ? page.selected.map((idea) => idea.title).join(" · ")
                      : title}
                  </span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                    {t.detached}
                  </span>
                </div>
              )}
              {strips.references && tab === "chat" && (
                <div className="flex min-h-0 max-w-full shrink-0 border-b px-3 pt-2 pb-1">
                  {strips.references}
                </div>
              )}
              <PinPlanningChat value={setPinned}>{chat}</PinPlanningChat>
            </section>
          </div>
        </StoryProvider>
      </PlanningProvider>
    </>
  );
}
