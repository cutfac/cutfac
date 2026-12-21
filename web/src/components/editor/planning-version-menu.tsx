import { Menu } from "@base-ui/react/menu";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, Columns2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

import { planTitle, type PlanVersion } from "../../../../src/core/planning.ts";
import { useMessages } from "../../i18n/index.ts";
import { errorText } from "../../lib/notify.ts";
import { workingRow } from "../../lib/row-meta.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { usePlanning } from "./planning-context.ts";
import { useStoryInteraction } from "./story-interaction.tsx";

export function CanvasMenuContent({
  children,
  align = "start",
}: {
  children: ReactNode;
  align?: "start" | "end";
}) {
  const view = useCanvasWindow();

  return (
    <Menu.Portal container={view.document.body}>
      <Menu.Positioner align={align} sideOffset={4} className="isolate z-50 outline-none">
        <Menu.Popup className="max-h-(--available-height) max-w-72 min-w-48 overflow-y-auto rounded-2xl bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/5 outline-none">
          {children}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  );
}

function ancestry(versions: readonly PlanVersion[], leaf: PlanVersion) {
  const steps: [PlanVersion, ...PlanVersion[]] = [leaf];
  const seen = new Set<string>();
  let next = leaf.parent;

  while (next && !seen.has(next)) {
    seen.add(next);
    const previous = versions.find((v) => v.id === next);

    if (!previous) break;

    if (!steps.some((step) => step.value.kind === previous.value.kind)) steps.unshift(previous);
    next = previous.parent;
  }

  return steps;
}

export function usePlanningVersions() {
  const { page, save } = usePlanning()!;
  const [compare, setCompare] = useState(false);
  const { state, dispatch } = useStoryInteraction();
  const version = page.version;
  const sameStage = page.book.versions.filter((v) => v.value.kind === version?.value.kind);
  const dirty = !!page.saved && page.kind !== "ideas";

  const error =
    save === "idle" || save === "saving" || save === "saved" ? undefined : errorText(save.error);

  const canCompare = !!version && (sameStage.length > 1 || dirty) && error === undefined;

  function openCompare() {
    if (state.matches({ ready: "playing" })) dispatch({ type: "cancel" });
    setCompare(true);
  }

  return {
    version,
    sameStage,
    dirty,
    error,
    canCompare,
    compare,
    openCompare,
    close: () => setCompare(false),
  };
}

export type PlanningVersions = ReturnType<typeof usePlanningVersions>;

export function PlanningBreadcrumb({
  menu,
  children,
}: {
  menu: PlanningVersions;
  children?: ReactNode;
}) {
  const { creative: t, canvasBar } = useMessages();
  const { page, show, select, disabled, save } = usePlanning()!;
  const { version, sameStage, dirty, canCompare, openCompare } = menu;
  const { current, versions } = page.book;

  if (!version) return <span className="mr-auto text-xs">{t.board}</span>;

  const active = current === version.id || workingRow(page.book) === version.id;
  const canSelect = page.kind !== "board" && !active && !dirty && menu.error === undefined;
  const number = (v: PlanVersion) => t.version(versions.indexOf(v) + 1);
  const actions = canCompare || canSelect || !!children;
  const [first, ...rest] = ancestry(versions, version);

  // Only the steps after the first shrink, so the breadcrumb's start and the version stay in view.
  const step = (v: PlanVersion, shrinks: boolean) =>
    v.id === version.id ? (
      <span
        key={v.id}
        className={cn("px-1 font-medium text-foreground", shrinks && "truncate")}
        aria-current="step"
      >
        {t[v.value.kind]}
      </span>
    ) : (
      <span className={cn("inline-flex items-center", shrinks && "min-w-0")} key={v.id}>
        <Button
          size="xs"
          className={cn(shrinks && "min-w-0 shrink")}
          variant="quiet"
          title={t[v.value.kind]}
          onClick={() => show(v)}
        >
          <span className="truncate">{t[v.value.kind]}</span>
        </Button>
        <ChevronRightIcon className="size-3 shrink-0" />
      </span>
    );

  return (
    <nav
      className="mr-auto grid grid-cols-[auto_minmax(0,1fr)_auto] items-center text-xs text-muted-foreground"
      aria-label={t.history}
    >
      {step(first, false)}
      <div className="flex min-w-0 items-center overflow-hidden">
        {rest.map((v) => step(v, true))}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="xs" variant="quiet" className="ml-0.5" />}>
          <span className="tabular-nums">{number(version)}</span>
          {active && <CheckIcon className="size-3 text-muted-foreground" aria-label={t.current} />}
          <ChevronDownIcon />
        </DropdownMenuTrigger>
        <CanvasMenuContent>
          {canCompare && (
            <DropdownMenuItem disabled={save === "saving"} onClick={openCompare}>
              <Columns2Icon />
              {canvasBar.versionCompare}
            </DropdownMenuItem>
          )}
          {children}
          {canSelect && (
            <DropdownMenuItem
              disabled={disabled || save === "saving"}
              onClick={() => void select("select")}
            >
              {t.currentVersion}
            </DropdownMenuItem>
          )}
          {actions && <DropdownMenuSeparator />}
          {sameStage.toReversed().map((v) => (
            <DropdownMenuItem key={v.id} onClick={() => show(v)} disabled={v.id === version.id}>
              <span className="tabular-nums">{number(v)}</span>
              <span className="truncate">{planTitle(v.value)}</span>
              {v.id === version.id && <CheckIcon className="ml-auto" />}
            </DropdownMenuItem>
          ))}
        </CanvasMenuContent>
      </DropdownMenu>
    </nav>
  );
}
