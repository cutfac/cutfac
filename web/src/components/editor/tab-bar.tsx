import { Option } from "effect";
import { ArrowLeftIcon, ChevronDownIcon, XIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  useState,
} from "react";

import {
  usePointerDrag,
  usePointerItems,
  VideoPointerTarget,
} from "@/components/item-pointer-provider";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TabMarkIcon, workText } from "@/components/work-state";
import { cn } from "@/lib/utils";

import { itemNotFoundMessage } from "../../../../src/core/errors.ts";
import { videoId } from "../../../../src/core/sceneSchema.ts";
import { api, type ItemSummary } from "../../api.ts";
import { href } from "../../hooks.ts";
import { useMessages } from "../../i18n/index.ts";
import type { EditorSessions } from "../../lib/editor-sessions.ts";
import { nthTab, stepTab, tabMark, tabRoute, type OpenTabs } from "../../lib/editor-tabs.ts";
import { pointerOf } from "../../lib/item-pointer.ts";
import { LiveState } from "../../lib/live.ts";
import { failureSeen } from "../../lib/render-seen.ts";
import { routeOf } from "../../lib/route.ts";
import { itemWork } from "../../lib/work.ts";
import { Hint } from "./hint.tsx";

function keyTarget(event: KeyboardEvent, tabs: OpenTabs, active: string): Option.Option<string> {
  if (event.key === "Tab") return stepTab(tabs, active, event.shiftKey ? -1 : 1);

  const [, number] = /^Digit([1-8])$/.exec(event.code) ?? [];

  return number === undefined ? Option.none() : nthTab(tabs, Number(number));
}

function go(target: string) {
  location.hash = target;
}

function overflows(strip: HTMLElement, count: number) {
  return count > 0 && strip.scrollWidth > strip.clientWidth + 1;
}

function revealActive(strip: HTMLElement) {
  const current = strip.querySelector<HTMLElement>("[data-active]");

  if (current === null) return;

  const bounds = strip.getBoundingClientRect();
  const tab = current.getBoundingClientRect();

  const delta =
    tab.left < bounds.left
      ? tab.left - bounds.left
      : tab.right > bounds.right
        ? tab.right - bounds.right
        : 0;

  if (delta !== 0) strip.scrollBy(delta, 0);
}

function titleOf(item: ItemSummary | undefined) {
  return item?.title ?? "";
}

/** The video tabs in the editor's title bar, with the way back to the board. */
export function EditorTabs({ sessions, route }: { sessions: EditorSessions; route: string }) {
  const t = useMessages();
  const tabs = useSyncExternalStore(sessions.subscribe, sessions.tabs);
  const live = usePointerItems();
  const drag = usePointerDrag("tab");
  const items = live.data;
  const loaded = LiveState.$is("Loaded")(live.state) ? live.state.data : undefined;
  const active = videoId(route);

  const [strip, setStrip] = useState<HTMLElement | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  const byId = new Map(items?.map((item) => [item.id, item] as const));

  const close = (id: string) => {
    const next = sessions.closeTab(id);

    if (id !== active) return;

    go(
      Option.match(next, {
        onNone: () => href("board"),
        onSome: (to) => href("item", to),
      }),
    );
  };

  const closeActive = useEffectEvent(() => close(active));
  const absence = useRef<{ id: string; controller: AbortController; retry: boolean } | null>(null);

  const resetCheck = useCallback(() => {
    absence.current?.controller.abort();
    absence.current = null;
  }, []);

  useEffect(() => resetCheck, [resetCheck]);

  useEffect(() => {
    if (absence.current && absence.current.id !== active) resetCheck();

    if (loaded === undefined) return;

    const exists = new Set(loaded.map((item) => item.id));

    sessions.keepOnly((id) => exists.has(id) || id === active);

    const normalized = active.normalize();

    if (exists.has(active) || loaded.some(({ id }) => id.normalize() === normalized)) {
      resetCheck();

      return;
    }

    const previous = absence.current;

    if (previous && !previous.retry) return;

    const check = { id: active, controller: new AbortController(), retry: false };
    absence.current = check;
    const { signal } = check.controller;

    function stillActive() {
      const [view, id] = routeOf(location.hash);

      return (
        !signal.aborted &&
        sessions.tabs().ids.includes(active) &&
        view === "item" &&
        id !== undefined &&
        videoId(id) === active
      );
    }

    function probe(stage: "initial" | "confirm") {
      void api.item(active, signal).catch((error) => {
        if (!stillActive()) return;

        // api.item preserves the server's message, not the HTTP status.
        if (!(error instanceof Error) || error.message !== itemNotFoundMessage(active)) {
          check.retry = previous === null;

          return;
        }

        if (stage === "confirm") return closeActive();

        // A sync tool may temporarily remove item.yaml while rewriting it.
        const timer = setTimeout(() => {
          if (stillActive()) probe("confirm");
        }, 1500);

        signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      });
    }

    probe("initial");
  }, [sessions, loaded, active, resetCheck]);

  useEffect(() => {
    if (loaded === undefined) return;

    const busy = new Set<string>();

    for (const item of loaded) {
      if (Option.isSome(tabMark(itemWork(item, failureSeen)))) busy.add(item.id);
    }

    sessions.markBusy(busy);
  }, [sessions, loaded]);

  useLayoutEffect(() => {
    if (strip === null) return;

    const measure = () => setOverflowing(overflows(strip, tabs.ids.length));

    measure();
  }, [strip, tabs.ids]);

  useLayoutEffect(() => {
    if (strip === null || !overflowing) return;

    if (!tabs.ids.includes(active)) return;

    revealActive(strip);
  }, [strip, active, tabs, overflowing]);

  useEffect(() => {
    if (strip === null) return;

    const observer = new ResizeObserver(() => {
      const next = strip.scrollWidth > strip.clientWidth + 1;

      setOverflowing(next);

      if (next) revealActive(strip);
    });

    observer.observe(strip);

    return () => observer.disconnect();
  }, [strip]);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      !event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.isComposing
    )
      return;

    const target = keyTarget(event, tabs, active);

    if (Option.isNone(target) || videoId(target.value) === active) return;

    event.preventDefault();
    go(href("item", target.value));
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);

    addEventListener("keydown", listener);

    return () => removeEventListener("keydown", listener);
  }, []);

  const inScene = active !== route;

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <a
        href={inScene ? href("item", active) : href("board")}
        className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "shrink-0")}
      >
        <ArrowLeftIcon data-icon="inline-start" />
        {inScene ? t.scenes.full : t.nav.board}
      </a>
      <nav
        ref={setStrip}
        aria-label={t.tabs.label}
        className="no-scrollbar flex min-w-24 flex-1 items-center gap-0.5 overflow-x-auto"
      >
        {tabs.ids.map((id, index) => {
          const item = byId.get(id);
          const isActive = id === active;
          const title = titleOf(item);
          const work = item === undefined ? undefined : itemWork(item, failureSeen);
          const mark = work === undefined ? Option.none() : tabMark(work);
          const state = work === undefined ? undefined : workText(work, t);

          const tooltip =
            item === undefined ? undefined : t.nav.videoTitle(title, t.status[item.status], state);

          const previous = index > 0 ? tabs.ids[index - 1] : undefined;
          const separator = previous !== undefined && previous !== active && !isActive;

          const link = (
            <a
              href={href("item", tabRoute(tabs, id))}
              draggable={!!item}
              onDragStart={item && ((event) => drag(event, pointerOf(item)))}
              aria-current={isActive ? "page" : undefined}
              title={Option.isSome(mark) ? undefined : tooltip}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  close(id);
                }
              }}
              onMouseDown={(event) => {
                if (event.button === 1) event.preventDefault();
              }}
              className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-2xl pr-6 pl-2.5 outline-none focus-visible:ring-2 focus-visible:ring-selection focus-visible:ring-inset"
            >
              {Option.isSome(mark) ? (
                <TabMarkIcon mark={mark.value} label={state} className="size-3" />
              ) : null}
              <span className="min-w-0 flex-1 truncate">{title}</span>
            </a>
          );

          return (
            <VideoPointerTarget
              key={id}
              tab
              item={item}
              radius="rounded-2xl"
              data-tab={id}
              {...(isActive ? { "data-active": "" } : {})}
              className={cn(
                "group relative flex h-7 min-w-24 shrink grow-0 basis-42 border border-border bg-muted/35 text-muted-foreground transition-colors focus-within:bg-muted/65 focus-within:text-foreground hover:bg-muted/65 hover:text-foreground [&>span]:flex [&>span]:min-w-0 [&>span]:flex-1",
                isActive &&
                  "border-foreground/15 bg-muted text-foreground shadow-sm focus-within:bg-muted focus-within:text-foreground hover:bg-muted hover:text-foreground",
                separator &&
                  "before:pointer-events-none before:absolute before:inset-y-2 before:-left-px before:w-px before:bg-border group-focus-within:before:opacity-0 group-hover:before:opacity-0",
              )}
            >
              {Option.isSome(mark) && tooltip !== undefined ? (
                <Hint label={tooltip}>{link}</Hint>
              ) : (
                link
              )}
              <button
                type="button"
                data-tab-close
                aria-label={t.tabs.close(title)}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    close(id);
                  }
                }}
                onMouseDown={(event) => {
                  if (event.button === 1) event.preventDefault();
                }}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  close(id);
                }}
                className={cn(
                  "absolute top-1/2 right-1 grid size-4.5 -translate-y-1/2 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-foreground/15 hover:text-foreground focus-visible:ring-2 focus-visible:ring-selection focus-visible:outline-none focus-visible:ring-inset",
                  isActive && "opacity-100",
                )}
              >
                <XIcon className="size-3" />
              </button>
            </VideoPointerTarget>
          );
        })}
      </nav>
      {overflowing ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                data-tab-list
                aria-label={t.tabs.all}
                className="shrink-0"
              />
            }
          >
            <ChevronDownIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44">
            {tabs.ids.map((id) => {
              const item = byId.get(id);
              const isActive = id === active;
              const title = titleOf(item);
              const work = item === undefined ? undefined : itemWork(item, failureSeen);
              const mark = work === undefined ? Option.none() : tabMark(work);
              const state = work === undefined ? undefined : workText(work, t);

              return (
                <DropdownMenuItem
                  key={id}
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => {
                    go(href("item", tabRoute(tabs, id)));
                  }}
                >
                  {isActive ? (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute inset-0 rounded-xl bg-muted"
                    />
                  ) : null}
                  <span className="relative flex min-w-0 items-center gap-2">
                    {Option.isSome(mark) ? (
                      <TabMarkIcon mark={mark.value} label={state} className="size-3" />
                    ) : null}
                    <span className="min-w-0 truncate">{title}</span>
                  </span>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
