import {
  AppWindowIcon,
  ChevronDownIcon,
  Columns2Icon,
  PanelsTopLeftIcon,
  XIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import type { AgentChoice } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { useCanvasCommands, type CanvasCommand } from "../../lib/canvas-commands.ts";
import { CanvasExit, useCanvasDetach } from "./canvas-window.tsx";
import { usePlanning } from "./planning-context.ts";
import { PlanningActions } from "./planning-tools.tsx";
import {
  CanvasMenuContent,
  PlanningBreadcrumb,
  usePlanningVersions,
} from "./planning-version-menu.tsx";

export interface CanvasBarProps {
  total: number;
  count: number;
  painted: number;
  valid: boolean;
  locked: boolean;
  comparing: boolean;
  compareKind?: "mine" | "agent";
  updated: boolean;
  submitting: boolean;
  previewing: boolean;
  agent: AgentChoice;
  onToggleCompare: () => void;
  handoff: () => void;
  make: () => void;
  close: () => void;
}

export function CanvasBar({
  total,
  count,
  painted,
  valid,
  locked,
  comparing,
  compareKind,
  updated,
  submitting,
  previewing,
  agent,
  onToggleCompare,
  handoff,
  make,
  close,
}: CanvasBarProps): React.JSX.Element {
  const { story, creative, canvas, composer, canvasBar: t } = useMessages();
  const { making, save, page } = usePlanning()!;
  const blank = page.kind === "blank";
  const menu = usePlanningVersions();
  const detach = useCanvasDetach();
  const fold = barFolds(menu.dirty, detach?.detached ?? false);
  const labels = { mine: canvas.compareMine, agent: canvas.compareAgent };
  const before = compareKind ? labels[compareKind] : story.compare;

  const compareLabel = comparing
    ? compareKind === undefined
      ? story.after
      : canvas.backToNow
    : t.compareToggle(before);

  const makeLabel = making
    ? canvas.making
    : agent === "queue"
      ? composer.queue
      : painted
        ? story.colorMake
        : creative.make;

  const handoffBlocked = locked || !valid;
  const makeBlocked = handoffBlocked || making;

  const toggle: CanvasCommand = {
    id: "compareToggle",
    group: "view",
    label: compareLabel,
    icon: Columns2Icon,
    disabled: submitting || previewing,
    run: onToggleCompare,
  };

  const windows: CanvasCommand[] = [];

  if (detach) {
    windows.push(
      detach.detached
        ? { id: "dock", group: "window", label: t.dock, icon: PanelsTopLeftIcon, run: detach.dock }
        : { id: "detach", group: "window", label: t.detach, icon: AppWindowIcon, run: detach.open },
    );
  }

  const planCommands: CanvasCommand[] = [
    {
      id: "make",
      group: "make",
      label: makeLabel,
      keywords: [t.make],
      disabled: makeBlocked,
      run: make,
    },
    {
      id: "makeWithRequest",
      group: "make",
      label: t.makeWithRequest,
      disabled: handoffBlocked,
      run: handoff,
    },
    {
      id: "versionCompare",
      group: "view",
      label: t.versionCompare,
      icon: Columns2Icon,
      disabled: !menu.canCompare || save === "saving",
      run: menu.openCompare,
    },
    ...(updated ? [toggle] : []),
  ];

  useCanvasCommands("bar", [
    ...(blank ? [] : planCommands),
    ...windows,
    {
      id: "exit",
      group: "window",
      label: t.exit,
      icon: XIcon,
      run: detach?.detached ? detach.dock : close,
    },
  ]);

  return (
    <div className="@container/bar flex min-h-7 min-w-0 shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto whitespace-nowrap">
      <PlanningBreadcrumb menu={menu}>
        {updated && (
          <DropdownMenuItem disabled={submitting || previewing} onClick={onToggleCompare}>
            {compareLabel}
          </DropdownMenuItem>
        )}
      </PlanningBreadcrumb>
      {!blank && (
        <PlanningActions menu={menu} previewing={previewing} labelClassName={fold.edits} />
      )}
      {!previewing && !blank && (
        <>
          {comparing && (
            <Button size="xs" variant="soft" disabled={submitting} onClick={onToggleCompare}>
              <span className="@max-3xl/bar:sr-only">{t.viewing(before)} · </span>
              {compareLabel}
            </Button>
          )}
          <span className={cn("px-1 text-xs text-muted-foreground tabular-nums", fold.duration)}>
            {total}
            {story.seconds} · {count}
            {story.shots}
          </span>
          <div className="flex shrink-0 items-center overflow-hidden rounded-2xl *:rounded-none">
            <Button size="sm" disabled={makeBlocked} title={creative.handoff} onClick={make}>
              {making && <Spinner />}
              {makeLabel}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={handoffBlocked}
                aria-label={t.makeWithRequest}
                title={t.makeWithRequest}
                render={<Button size="icon-sm" className="-ml-px" />}
              >
                <ChevronDownIcon />
              </DropdownMenuTrigger>
              <CanvasMenuContent align="end">
                <DropdownMenuItem disabled={handoffBlocked} onClick={handoff}>
                  {t.makeWithRequest}
                </DropdownMenuItem>
              </CanvasMenuContent>
            </DropdownMenu>
          </div>
        </>
      )}
      {!previewing && <CanvasExit close={close} labelClassName={fold.dock} />}
    </div>
  );
}

/**
 * Below these bar widths the edit and dock labels fold to icons and the duration hides, before the
 * breadcrumb has to shrink. Each fits the longest content for its state: English labels, a
 * three-step breadcrumb, and in the canvas window the labelled dock button.
 */
function barFolds(dirty: boolean, detached: boolean) {
  const edits = "@max-[58rem]/bar:sr-only";

  if (!dirty) return { edits, dock: "@max-4xl/bar:sr-only", duration: "@max-3xl/bar:hidden" };

  return {
    edits,
    dock: "@max-[75rem]/bar:sr-only",
    duration: detached ? "@max-5xl/bar:hidden" : "@max-[62rem]/bar:hidden",
  };
}
